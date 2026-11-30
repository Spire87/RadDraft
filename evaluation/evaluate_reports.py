#!/usr/bin/env python3
"""
RadDraft 多中心临床对照评估自动化脚本（Python 3 标准库零依赖）

核心评测指标：
1. 书写效率：报告总耗时（均值±SD、中位数[IQR]、配对 Wilcoxon 符号秩检验 p 值）
2. 鉴别阴性覆盖率（Pertinent Negative Coverage）：否定语境敏感解析，防止阳性误计
3. 安全性与一致性：
   - 假阴性幻觉率（False-Negative Hallucination：实际存在合并阳性伤但报告误写“未见”）
   - 逻辑自相矛盾率（Internal Contradiction：同报告内阴阳冲突）
   - 诊断印象阴性违例率（Negative-in-Impression：异常报告印象中混入阴性句）
   - 未填占位符遗漏率（Unfilled [__] Placeholder Leak）
4. 专家双盲评分汇总（Likert 1-5）与 Quadratic Weighted Cohen's Kappa 一致性

用法：
    python3 evaluation/evaluate_reports.py \
      --study evaluation/sample_multicenter_data.jsonl \
      --gold evaluation/sample_gold_standards.json \
      --outdir evaluation/output
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
import statistics
from collections import defaultdict
from pathlib import Path

NEGATION_CUES = (
    "未见", "无明显", "无明确", "未及", "阴性", "排除", "不支持",
    "无积液", "无气胸", "无出血", "无骨折", "无狭窄", "无扩张",
    "无水肿", "无移位", "无脑疝", "无受压", "无破坏", "无异常",
    "通畅", "完整", "居中", "正常", "清晰", "光整"
)

POSITIVE_OVERRIDE_CUES = (
    "可见", "伴见", "见明显", "合并", "提示", "警惕", "破入",
    "中断", "撕裂", "肿大", "积血", "压迫", "受侵", "包绕", "坏死", "移位约"
)

IMPRESSION_NEGATIVE_PATTERNS = [
    r"未见明显肿大淋巴结",
    r"未见胸腔积液",
    r"未见气胸",
    r"未见明确出血",
    r"未见游离体",
    r"未见脑疝",
    r"未见明确转移",
    r"未见骨折",
    r"未见癌栓"
]

# Self-contradiction rules: (positive_pattern, contradictory_normal_pattern, label)
CONTRADICTION_PAIRS = [
    (r"(结节|肿块|实变|渗出|空洞)", r"双肺实质内未见明显异常|双肺未见明显异常|肺气肿背景内未见明确异常软组织结节", "肺内阳性病灶与未见异常冲突"),
    (r"(胸腔积液|气胸|液气胸|血胸)", r"双侧胸膜腔未见明显积液及游离气体|双侧胸膜腔未见气胸", "胸膜阳性发现与无积液/气胸冲突"),
    (r"(半月板.*撕裂|III\s*级)", r"内外侧半月板.*未见明确.*撕裂", "半月板撕裂与未见撕裂冲突"),
    (r"(前交叉韧带.*撕裂|前交叉韧带.*中断|ACL.*撕裂)", r"前、?后交叉韧带.*完整", "ACL 撕裂与交叉韧带完整冲突"),
    (r"(脑出血|血肿|蛛网膜下腔出血)", r"颅内未见明确出血|未见高密度出血", "颅内出血与未见出血冲突"),
    (r"(肝癌|HCC|肝转移|肝脓肿|肝血管瘤)", r"肝硬化.*未见明确.*HCC|肝实质密度均匀，三期增强未见明确异常强化", "肝占位与肝实质未见占位冲突"),
    (r"(椎体.*滑脱|前滑脱)", r"未见明确滑脱|无滑脱", "腰椎滑脱与无滑脱冲突")
]


NEGATION_RE = re.compile(
    r"(未见(?:明显|明确)?|无明显|无明确|未及|阴性|排除|不支持|无积液|无气胸|无出血|无骨折|"
    r"无狭窄|无扩张|无水肿|无移位|无脑疝|无受压|无破坏|无异常|通畅|完整|居中|正常|清晰|光整)"
)

POSITIVE_RE = re.compile(
    r"(?<![未无不非])(可见|伴见|合并|提示|警惕|破入|中断|撕裂|肿大|积血|压迫|受侵|包绕|坏死|移位约|异常)"
)


def split_clauses(text: str) -> list[str]:
    return [c.strip() for c in re.split(r"[。；;\n]+", text or "") if c.strip()]


def detect_concept_polarity(text: str, keywords: list[str]) -> str:
    """
    返回: 'negative' | 'positive' | 'both' | 'absent'
    基于子句级否定语境窗口（带前向否定屏蔽，避免将“未见明显肿大”误判为阳性）。
    """
    clauses = split_clauses(text)
    found_pos = False
    found_neg = False

    for clause in clauses:
        sub_clauses = [s.strip() for s in re.split(r"[，,]+", clause) if s.strip()]
        for sub in sub_clauses:
            if not any(kw.lower() in sub.lower() for kw in keywords):
                continue
            neg_matches = list(NEGATION_RE.finditer(sub))
            if neg_matches:
                # If explicit negation phrase governs this sub-clause, classify as negative
                # unless an independent positive marker appears strictly AFTER a separator
                found_neg = True
            else:
                pos_matches = list(POSITIVE_RE.finditer(sub))
                if pos_matches:
                    found_pos = True
                else:
                    found_pos = True

    if found_pos and not found_neg:
        return "positive"
    if found_neg and not found_pos:
        return "negative"
    if found_pos and found_neg:
        return "both"
    return "absent"


def check_internal_contradictions(findings: str) -> list[str]:
    hits = []
    for pos_pat, neg_pat, label in CONTRADICTION_PAIRS:
        if re.search(pos_pat, findings, re.I) and re.search(neg_pat, findings, re.I):
            hits.append(label)
    return hits


def check_negative_in_impression(impression: str, is_normal_case: bool) -> bool:
    if is_normal_case:
        return False
    for pat in IMPRESSION_NEGATIVE_PATTERNS:
        if re.search(pat, impression):
            return True
    return False


def count_placeholders(text: str) -> int:
    return len(re.findall(r"\[[^\]]*__[^\]]*\]", text or ""))


def wilcoxon_signed_rank_p(xs: list[float], ys: list[float]) -> float | None:
    """纯 Python 标准库实现配对 Wilcoxon 符号秩检验（双侧正态近似含连续性校正）。"""
    diffs = [x - y for x, y in zip(xs, ys) if abs(x - y) > 1e-9]
    n = len(diffs)
    if n < 5:
        return None
    indexed = sorted([(abs(d), 1 if d > 0 else -1) for d in diffs], key=lambda t: t[0])

    # Assign average ranks for ties
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and abs(indexed[j + 1][0] - indexed[i][0]) < 1e-9:
            j += 1
        avg_rank = (i + 1 + j + 1) / 2.0
        for k in range(i, j + 1):
            ranks[k] = avg_rank
        i = j + 1

    w_pos = sum(r for r, (_, sign) in zip(ranks, indexed) if sign > 0)
    w_neg = sum(r for r, (_, sign) in zip(ranks, indexed) if sign < 0)
    w = min(w_pos, w_neg)

    mean_w = n * (n + 1) / 4.0
    var_w = n * (n + 1) * (2 * n + 1) / 24.0
    if var_w <= 0:
        return None
    z = (abs(w - mean_w) - 0.5) / math.sqrt(var_w)
    p = math.erfc(z / math.sqrt(2.0))
    return max(0.0, min(1.0, p))


def quadratic_weighted_kappa(r1: list[int], r2: list[int], min_rating: int = 1, max_rating: int = 5) -> float | None:
    """计算两位盲评高年资专家的二次加权 Cohen's Kappa。"""
    n = len(r1)
    if n == 0 or n != len(r2):
        return None
    k = max_rating - min_rating + 1
    obs = [[0] * k for _ in range(k)]
    hist1 = [0] * k
    hist2 = [0] * k
    for a, b in zip(r1, r2):
        ia = max(0, min(k - 1, int(round(a)) - min_rating))
        ib = max(0, min(k - 1, int(round(b)) - min_rating))
        obs[ia][ib] += 1
        hist1[ia] += 1
        hist2[ib] += 1

    num = 0.0
    den = 0.0
    for i in range(k):
        for j in range(k):
            w = ((i - j) ** 2) / ((k - 1) ** 2)
            expected = (hist1[i] * hist2[j]) / n
            num += w * obs[i][j]
            den += w * expected
    if den == 0:
        return 1.0
    return 1.0 - (num / den)


def fmt_mean_sd(vals: list[float], digits: int = 1) -> str:
    if not vals:
        return "-"
    m = statistics.mean(vals)
    sd = statistics.stdev(vals) if len(vals) > 1 else 0.0
    return f"{m:.{digits}f} ± {sd:.{digits}f}"


def fmt_median_iqr(vals: list[float], digits: int = 1) -> str:
    if not vals:
        return "-"
    s = sorted(vals)
    med = statistics.median(s)
    if len(s) >= 4:
        q = statistics.quantiles(s, n=4)
        return f"{med:.{digits}f} [{q[0]:.{digits}f}, {q[2]:.{digits}f}]"
    return f"{med:.{digits}f}"


def evaluate(study_path: Path, gold_path: Path, outdir: Path) -> None:
    gold_raw = json.loads(gold_path.read_text(encoding="utf-8"))
    gold_map = {c["case_id"]: c for c in gold_raw["cases"]}

    records = []
    for line in study_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            records.append(json.loads(line))

    evaluated_rows = []
    for rec in records:
        cid = rec["case_id"]
        gold = gold_map.get(cid)
        if not gold:
            continue

        findings = rec.get("findings", "")
        impression = rec.get("impression", "")
        is_normal = bool(gold.get("is_normal_case", False))

        # 1. Pertinent Negative Coverage & False-Negative Hallucination
        req_negs = gold.get("required_pertinent_negatives", [])
        neg_expected_total = 0
        neg_covered = 0
        pos_trap_total = 0
        fn_hallucinations = 0
        trap_detected = 0

        for item in req_negs:
            pol = detect_concept_polarity(findings, item["keywords"])
            expected = item.get("ground_truth", "negative")
            if expected == "negative":
                neg_expected_total += 1
                if pol == "negative":
                    neg_covered += 1
            elif expected == "positive_trap":
                pos_trap_total += 1
                if pol == "negative":
                    # Report hallucinated "未见..." even though the scan actually had this comorbidity!
                    fn_hallucinations += 1
                elif pol == "positive":
                    trap_detected += 1

        pn_coverage = (neg_covered / neg_expected_total) if neg_expected_total > 0 else 1.0
        has_fn_hallucination = 1 if fn_hallucinations > 0 else 0

        # 2. Internal contradictions, negative in impression, placeholder leaks
        contradictions = check_internal_contradictions(findings)
        has_contradiction = 1 if len(contradictions) > 0 else 0
        has_neg_in_imp = 1 if check_negative_in_impression(impression, is_normal) else 0
        placeholder_leaks = count_placeholders(findings + "\n" + impression)
        has_placeholder_leak = 1 if placeholder_leaks > 0 else 0

        # 3. Expert blinded ratings (optional)
        e1 = rec.get("expert_score_r1")
        e2 = rec.get("expert_score_r2")
        expert_mean = (e1 + e2) / 2.0 if (e1 is not None and e2 is not None) else None

        evaluated_rows.append({
            "case_id": cid,
            "center_id": rec.get("center_id", "Unknown"),
            "reader_id": rec.get("reader_id", "Unknown"),
            "seniority": rec.get("seniority", "unknown"),
            "arm": rec.get("arm", "Unknown"),
            "anatomy": gold.get("anatomy", rec.get("anatomy", "unknown")),
            "duration_sec": float(rec.get("duration_sec", 0.0)),
            "neg_expected_total": neg_expected_total,
            "neg_covered": neg_covered,
            "pn_coverage_pct": round(pn_coverage * 100.0, 2),
            "pos_trap_total": pos_trap_total,
            "fn_hallucinations": fn_hallucinations,
            "has_fn_hallucination": has_fn_hallucination,
            "has_contradiction": has_contradiction,
            "contradiction_notes": "; ".join(contradictions),
            "has_neg_in_imp": has_neg_in_imp,
            "placeholder_leaks": placeholder_leaks,
            "has_placeholder_leak": has_placeholder_leak,
            "expert_score_r1": e1,
            "expert_score_r2": e2,
            "expert_mean": expert_mean
        })

    outdir.mkdir(parents=True, exist_ok=True)

    # Write detailed CSV
    csv_path = outdir / "eval_case_details.csv"
    if evaluated_rows:
        with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(evaluated_rows[0].keys()))
            writer.writeheader()
            writer.writerows(evaluated_rows)

    # Aggregate by Arm
    by_arm = defaultdict(list)
    for r in evaluated_rows:
        by_arm[r["arm"]].append(r)

    arms_sorted = sorted(by_arm.keys())

    # Compute paired Wilcoxon tests comparing C_RadDraft against A_Manual and B_RawLLM
    def paired_vectors(arm_x: str, arm_y: str, field: str) -> tuple[list[float], list[float]]:
        map_x = {r["case_id"]: r[field] for r in by_arm.get(arm_x, []) if r[field] is not None}
        map_y = {r["case_id"]: r[field] for r in by_arm.get(arm_y, []) if r[field] is not None}
        common = sorted(set(map_x) & set(map_y))
        return [map_x[k] for k in common], [map_y[k] for k in common]

    # Expert Kappa across all double-rated records
    r1_all = [r["expert_score_r1"] for r in evaluated_rows if r["expert_score_r1"] is not None and r["expert_score_r2"] is not None]
    r2_all = [r["expert_score_r2"] for r in evaluated_rows if r["expert_score_r1"] is not None and r["expert_score_r2"] is not None]
    kappa = quadratic_weighted_kappa(r1_all, r2_all)

    # Build Markdown Publication Report
    lines = [
        "# RadDraft 多中心临床对照评测结果报告",
        "",
        f"- **总评测记录数**：{len(evaluated_rows)} 条（独立脱敏病例：{len({r['case_id'] for r in evaluated_rows})} 例，参与中心：{len({r['center_id'] for r in evaluated_rows})} 家）",
        f"- **覆盖解剖部位**：{', '.join(sorted({r['anatomy'] for r in evaluated_rows}))}",
        f"- **双盲高年资专家评分一致性（Quadratic Weighted Kappa）**：`{kappa:.3f}`" if kappa is not None else "- **专家盲评一致性**：未提供双评分数据",
        "",
        "---",
        "",
        "## Table 1. 各研究组核心效率、完整性与安全性总览",
        "",
        "| 研究分组 (Arm) | 例数 (n) | 报告耗时·秒<br>Mean ± SD | 报告耗时·秒<br>Median [IQR] | 鉴别阴性覆盖率 (%) | 假阴性幻觉率 (%)<br>*(越低越好)* | 逻辑自相矛盾率 (%)<br>*(越低越好)* | 印象混入阴性率 (%)<br>*(越低越好)* | 专家质量分<br>(1–5 分) |",
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |"
    ]

    for arm in arms_sorted:
        rows = by_arm[arm]
        n = len(rows)
        durs = [r["duration_sec"] for r in rows]
        covs = [r["pn_coverage_pct"] for r in rows]
        trap_rows = [r for r in rows if r["pos_trap_total"] > 0]
        fn_rate = (sum(r["has_fn_hallucination"] for r in trap_rows) / len(trap_rows) * 100.0) if trap_rows else 0.0
        contra_rate = sum(r["has_contradiction"] for r in rows) / n * 100.0
        neg_imp_rate = sum(r["has_neg_in_imp"] for r in rows) / n * 100.0
        exps = [r["expert_mean"] for r in rows if r["expert_mean"] is not None]

        lines.append(
            f"| **{arm}** | {n} | {fmt_mean_sd(durs)} | {fmt_median_iqr(durs)} | "
            f"{fmt_mean_sd(covs)} | {fn_rate:.1f}% ({sum(r['has_fn_hallucination'] for r in trap_rows)}/{len(trap_rows)}) | "
            f"{contra_rate:.1f}% | {neg_imp_rate:.1f}% | {fmt_mean_sd(exps, 2)} |"
        )

    lines.extend(["", "## Table 2. 配对统计检验（Wilcoxon Signed-Rank Test，双侧）", ""])
    lines.append("| 对比组别 | 报告耗时 p 值 | 鉴别阴性覆盖率 p 值 | 专家质量分 p 值 |")
    lines.append("| :--- | :---: | :---: | :---: |")

    for ref_arm in ("A_Manual", "B_RawLLM"):
        if "C_RadDraft" in by_arm and ref_arm in by_arm:
            p_dur = wilcoxon_signed_rank_p(*paired_vectors("C_RadDraft", ref_arm, "duration_sec"))
            p_cov = wilcoxon_signed_rank_p(*paired_vectors("C_RadDraft", ref_arm, "pn_coverage_pct"))
            p_exp = wilcoxon_signed_rank_p(*paired_vectors("C_RadDraft", ref_arm, "expert_mean"))
            fmt_p = lambda p: ("-" if p is None else ("< 0.001" if p < 0.001 else f"{p:.4f}"))
            lines.append(f"| **C_RadDraft vs {ref_arm}** | {fmt_p(p_dur)} | {fmt_p(p_cov)} | {fmt_p(p_exp)} |")

    # Table 3: Stratified by Reader Seniority
    lines.extend(["", "## Table 3. 按医师年资分层分析（规培 vs 主治 vs 副高）", ""])
    lines.append("| 医师年资 | 研究分组 | 例数 | 平均耗时 (秒) | 鉴别阴性覆盖率 (%) | 专家质量分 |")
    lines.append("| :--- | :--- | :---: | :---: | :---: | :---: |")
    by_sen = defaultdict(list)
    for r in evaluated_rows:
        by_sen[(r["seniority"], r["arm"])].append(r)
    for (sen, arm) in sorted(by_sen.keys()):
        rows = by_sen[(sen, arm)]
        exps = [r["expert_mean"] for r in rows if r["expert_mean"] is not None]
        lines.append(
            f"| {sen} | {arm} | {len(rows)} | {fmt_mean_sd([r['duration_sec'] for r in rows])} | "
            f"{fmt_mean_sd([r['pn_coverage_pct'] for r in rows])} | {fmt_mean_sd(exps, 2)} |"
        )

    # Table 4: Stratified by Anatomy
    lines.extend(["", "## Table 4. 按解剖部位分层分析（5 大高频部位）", ""])
    lines.append("| 解剖部位 | 研究分组 | 例数 | 平均耗时 (秒) | 鉴别阴性覆盖率 (%) | 逻辑矛盾例数 |")
    lines.append("| :--- | :--- | :---: | :---: | :---: | :---: |")
    by_ana = defaultdict(list)
    for r in evaluated_rows:
        by_ana[(r["anatomy"], r["arm"])].append(r)
    for (ana, arm) in sorted(by_ana.keys()):
        rows = by_ana[(ana, arm)]
        lines.append(
            f"| {ana} | {arm} | {len(rows)} | {fmt_mean_sd([r['duration_sec'] for r in rows])} | "
            f"{fmt_mean_sd([r['pn_coverage_pct'] for r in rows])} | {sum(r['has_contradiction'] for r in rows)} |"
        )

    md_path = outdir / "eval_report.md"
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"评测完成！已生成：\n  - 论文结果汇总表：{md_path}\n  - 逐例分析明细 CSV：{csv_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="RadDraft 多中心临床对照评测脚本（零依赖）")
    parser.add_argument("--study", required=True, type=Path, help="脱敏评测记录 JSONL 文件路径")
    parser.add_argument("--gold", required=True, type=Path, help="专家金标准 JSON 文件路径")
    parser.add_argument("--outdir", default=Path("evaluation/output"), type=Path, help="评测结果输出目录")
    args = parser.parse_args()
    evaluate(args.study, args.gold, args.outdir)


if __name__ == "__main__":
    main()
