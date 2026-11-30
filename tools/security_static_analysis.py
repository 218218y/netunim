"""Run pinned local rules and report findings without source excerpts."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

RULES_DIRECTORY = "netunim-scan-rules"


def summarize(report):
    if report["errors"] or not report["paths"]["scanned"]:
        raise ValueError("Static analysis did not complete successfully")
    findings = []
    for result in report["results"]:
        extra = result["extra"]
        metadata = extra["metadata"]
        confidence = metadata.get("confidence", "UNKNOWN").upper()
        impact = metadata.get("impact", "UNKNOWN").upper()
        findings.append({
            "rule": result["check_id"].partition(f".{RULES_DIRECTORY}.")[-1] or result["check_id"],
            "path": result["path"],
            "line": result["start"]["line"],
            "confidence": confidence,
            "impact": impact,
            "blocking": extra["severity"] == "ERROR" and (
                confidence in {"HIGH", "UNKNOWN"} or (impact == "HIGH" and confidence == "MEDIUM")
            ),
        })
    return {"scanned_files": len(report["paths"]["scanned"]), "findings": findings}


def scan(scanner, upstream, output):
    with tempfile.TemporaryDirectory(prefix="netunim-sast-") as temporary:
        scratch = Path(temporary)
        selected = scratch / RULES_DIRECTORY
        for scope in ("javascript", "typescript", "python", "html"):
            rules = [rule for rule in (upstream / scope).rglob("*.yaml")
                     if "security" in rule.relative_to(upstream).parts and not rule.name.endswith(".test.yaml")]
            if not rules:
                raise SystemExit(f"No static analysis rules for {scope}")
            for rule in rules:
                target = selected / rule.relative_to(upstream)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(rule, target)

        raw = scratch / "opengrep.json"
        result = subprocess.run([
            scanner, "scan", "--config", selected, "--strict", "--disable-nosem",
            "--taint-intrafile", "--enable-interfile", "--interfile-depth=-1", "--severity=ERROR",
            "--include=*.js", "--include=*.mjs", "--include=*.cjs", "--include=*.jsx",
            "--include=*.ts", "--include=*.mts", "--include=*.cts", "--include=*.tsx",
            "--include=*.py", "--include=*.html", "--json", "--output", raw, ".",
        ])
        if result.returncode:
            raise SystemExit(f"Opengrep failed with exit code {result.returncode}")
        report = summarize(json.loads(raw.read_text(encoding="utf8")))

    output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    blocking = [finding for finding in report["findings"] if finding["blocking"]]
    for finding in blocking:
        print(f'{finding["path"]}:{finding["line"]} {finding["rule"]}')
    print(f'Static analysis scanned {report["scanned_files"]} files and reported {len(blocking)} blocking findings.')
    return int(bool(blocking))


if __name__ == "__main__":
    raise SystemExit(scan(*map(Path, sys.argv[1:])))
