#!/usr/bin/env python3
"""Which is which: PYTHON (deterministic, free to rerun) vs LLM (judgment) vs HYBRID.

  python3 scripts/automate.py auto "<task>" [--dry-run|--file F|--out P|--old A --new B [--word] [--write] [--force]]
  python3 scripts/automate.py classify "<task>"
  python3 scripts/automate.py list [--route python|hybrid|llm] | show <id>
  python3 scripts/automate.py run audit|sync|env|git|inventory|verify|data|scaffold|codemod [--dry-run]
  python3 scripts/automate.py doctor    # FAIL=broken, WARN=catalog drifted after system changes
  python3 scripts/automate.py upgrade   # auto-fix mechanical drift (report table, register new scripts as HYBRID), write pending.json
  python3 scripts/automate.py report    # regenerates table in docs/AUTOMATION.md
  python3 scripts/automate.py selftest
"""
import argparse, csv, json, os, re, subprocess, sys, tempfile
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

try:
    import fcntl
except ImportError:  # non-Unix: upgrade lock is best-effort only
    fcntl = None

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "scripts/automation/catalog.json"
PENDING = ROOT / "scripts/automation/pending.json"
SKIP = {"node_modules", ".next", ".git", "target", ".worktrees", "test-results", ".vitest", ".storage", "__pycache__"}
PY_KW = ["run lint", "typecheck", "run test", "verify", "run build", "npm run build", "scan", "count rows", "rename across", "replace everywhere",
         "scaffold", "generate stub", "check sync", "undocumented", "env var", "git status", "what changed", "worktree",
         "inventory", "largest files", "parse csv", "summarize json", "list files", "extract routes"]
LLM_KW = ["diagnose", "debug", "root cause", "decide", "choose", "architecture", "why is", "why does", "review ux",
          "design critique", "threat model", "security", "vulnerabilities", "abuse path", "write documentation",
          "draft adr", "is this safe", "brainstorm", "should we", "explain why", "confusing"]
HYBRID_KW = ["fix", "refactor", "migrate", "upgrade", "improve performance", "slow"]
EXPLICIT_RUN = re.compile(r"\s*(run|verify|generate|scaffold|scan|count|list|check)\b")
TEXT_EXTS = {".ts", ".tsx", ".rs", ".md", ".json", ".css"}
MAX_DATA_BYTES, MAX_DATA_ROWS = 5_000_000, 10_000


def catalog_data():
    data = json.loads(CATALOG.read_text())
    if data.get("schema") != 1:  # explicit raise: `assert` is stripped under python -O
        raise RuntimeError(f"catalog schema {data.get('schema')!r} != 1: migrate catalog.json + automate.py together")
    return data


def load():
    return catalog_data()["tasks"]


def check_catalog(tasks):
    """Hard errors only; drift (new routes/files/scripts) is doctor's WARN job."""
    err = []
    if len({t["id"] for t in tasks}) != len(tasks):
        err.append("duplicate catalog ids")
    for t in tasks:
        if t["route"] not in {"python", "hybrid", "llm"}:
            err.append(f"{t['id']}: bad route {t['route']!r}")
        parts = (t.get("command") or "").split()
        if t["route"] == "python" and not (len(parts) >= 2 and parts[0] == "run" and parts[1] in RUNNERS):
            err.append(f"{t['id']}: python task without a runner in RUNNERS")
        if t["route"] == "hybrid" and len(parts) >= 2 and parts[0] == "run" and re.fullmatch(r"[a-z][a-z0-9-]*", parts[1]) and parts[1] not in RUNNERS:
            err.append(f"{t['id']}: hybrid task references unknown runner {parts[1]!r}")  # prose like "run verify/inventory (...)" is not a bare runner name
        if t["route"] == "llm" and (t["command"] is not None or t["deterministic"]):
            err.append(f"{t['id']}: llm task must have command=null, deterministic=false")
    return err


def _hits(kws, t):
    # word boundaries: "account" must not match "count"
    return [k for k in kws if re.search(r"\b" + re.escape(k).replace(r"\ ", r"\s+") + r"\b", t)]


def classify(text):
    t = text.lower()
    py, llm, hy = _hits(PY_KW, t), _hits(LLM_KW, t), _hits(HYBRID_KW, t)
    best, best_n = None, 0
    for task in load():
        # exact example phrase (3 pts) beats incidental long-word overlap (1 pt): "count rows by status" -> data-transform, not file-inventory
        n = sum(3 if ex.lower() in t else 1 if any(w in t for w in ex.lower().split() if len(w) > 4) else 0 for ex in task["examples"])
        if n > best_n:
            best, best_n = task, n
    if py and llm:
        route, why = "hybrid", f"python signals {py} + judgment signals {llm}"
    elif llm:
        route, why = "llm", f"judgment signals {llm}"
    elif hy and not EXPLICIT_RUN.match(t):
        # "fix the build" / "fix lint errors": action verb, outcome not predetermined
        route, why = "hybrid", f"action verb {hy}: python finds/measures, llm decides/fixes"
    elif py:
        route, why = "python", f"deterministic signals {py}"
    elif hy:
        route, why = "hybrid", f"action verb {hy} alone: python can find/measure, llm must decide/fix"
    elif best is not None and best_n >= 3:
        # exact example phrase (3) qualifies; incidental single-word overlap (e.g. "build") does not -> safe HYBRID default below
        route, why = best["route"], f"catalog match {best['id']}"
    else:
        route, why = "hybrid", "no clear signal: ask (1) same output every time? (2) repeated? (3) judgment needed?"
    return {"route": route, "why": why, "closest": best, "command": best["command"] if best else None, "strength": best_n}


def walk(base, exts=None):
    for p in (ROOT / base).rglob("*"):
        if SKIP & set(p.relative_to(ROOT).parts):
            continue
        if p.is_file() and (exts is None or p.suffix in exts):
            yield p


def safe_repo_path(s, allow_env_example=False):
    """Resolve inside ROOT; block traversal and .env* (except .env.example when allowed)."""
    p = Path(s)
    p = p.resolve() if p.is_absolute() else (ROOT / p).resolve()
    if not p.is_relative_to(ROOT.resolve()):
        raise ValueError(f"path escapes repo: {s}")
    if p.name == ".env" or (p.name.startswith(".env.") and not (allow_env_example and p.name == ".env.example")):
        raise ValueError(f"refusing secret-bearing path: {s}")
    return p


def tail(out, n=12):
    lines = [l for l in out.splitlines() if l.strip()]
    return "\n".join(lines[-n:]) if lines else "(no output)"


def normalize_rc(rc):
    return 0 if rc == 0 else 1


def _write_atomic(path, text):
    """Write via unique sibling temp + os.replace: interrupted/concurrent runs cannot leave half-written or colliding catalog/docs."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(text)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _safe_read(p):
    """File may vanish between walk() and read (dev servers write the tree): treat as empty, never crash a scan."""
    try:
        return p.read_text(errors="ignore")
    except OSError:
        return ""


def run_cmd(cmd, log=None):
    print(f"$ {' '.join(cmd)}")
    try:
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    except OSError as e:  # missing binary etc: FAIL step, do not abort remaining verify steps
        if log is not None:
            log.write(f"\n$ {' '.join(cmd)}\nOSError: {e}\n")
        print(f"FAIL cannot run: {e}")
        return 1
    full = r.stdout + r.stderr
    if log is not None:
        log.write(f"\n$ {' '.join(cmd)}\n{full}\n")
    print(tail(full))
    suffix = f" (signal {-r.returncode})" if r.returncode < 0 else ""
    print(("PASS" if r.returncode == 0 else f"FAIL exit={r.returncode}{suffix}"))
    return normalize_rc(r.returncode)


def cmd_verify(args):
    cmds = [["npm", "run", "lint"], ["npm", "run", "typecheck"], ["npm", "test"],
            ["bash", "scripts/test-backend.sh"], ["cargo", "clippy", "--manifest-path", "backend/Cargo.toml", "--all-targets", "--", "-D", "warnings"],
            ["npm", "run", "build"]]
    if getattr(args, "dry_run", False):
        [print(" ".join(c)) for c in cmds]
        return 0
    log_path = ROOT / "test-results/automation-verify.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    results = []
    with log_path.open("w") as log:
        for c in cmds:
            results.append(run_cmd(c, log))
    print(f"full log: {log_path.relative_to(ROOT)}")
    return 1 if any(results) else 0


def cmd_audit(args):
    pats = {"TODO/FIXME": r"\b(TODO|FIXME|XXX)\s*:", "console.log": r"console\.log", "gradient": r"linear-gradient|bg-gradient",
            "any": r":\s*any\b|as\s+any\b"}
    for name, pat in pats.items():
        found = []
        for p in walk("src", {".ts", ".tsx"}):
            for i, line in enumerate(_safe_read(p).splitlines(), 1):
                if re.search(pat, line):
                    found.append(f"{p.relative_to(ROOT)}:{i}:{line.strip()[:100]}")
        print(f"{name}: {len(found)}")
        [print(" ", h) for h in found[:20]]
    return 0


def env_keys():
    ex = set(re.findall(r"^([A-Z_][A-Z0-9_]*)=", (ROOT / ".env.example").read_text(), re.M)) if (ROOT / ".env.example").exists() else set()
    used = set()
    for base, pat in [("src", r"process\.env\.([A-Z_][A-Z0-9_]*)"), ("backend/src", r'(?:env::var|var)\("([A-Z_][A-Z0-9_]*)"\)')]:
        for p in walk(base, {".ts", ".tsx", ".rs"}):
            used.update(re.findall(pat, _safe_read(p)))
    return ex, used


def cmd_env(args):
    ex, used = env_keys()
    print(f".env.example: {len(ex)} keys; used in code: {len(used)}")
    print("used_not_in_example:", sorted(used - ex) or "none")
    print("in_example_not_used:", sorted(ex - used) or "none")
    return 0


def _norm_route(r):
    return re.sub(r"\{[^}]+\}|:[A-Za-z_][A-Za-z0-9_]*|\*\w*", ":p", r)


def routes_missing():
    routes = set()
    for p in walk("backend/src", {".rs"}):
        routes.update(re.findall(r'"(/api/[^"]+)"', _safe_read(p)))
    doc = (ROOT / "docs/ux/contracts/API_CHANGES.md").read_text(errors="ignore")
    missing = []
    for r in sorted(routes):
        n = _norm_route(r)
        base = n
        while base.endswith("/:p"):
            base = base[: -len("/:p")]
        if n not in doc and base not in doc:
            missing.append(r)
    return routes, missing


def shell_undoc():
    shell = (ROOT / "docs/ux/contracts/SHARED_COMPONENTS.md").read_text(errors="ignore")
    comps = [p.stem for p in (ROOT / "src/components/shell").glob("*.tsx")]
    return comps, [c for c in comps if c not in shell]


def cmd_sync(args):
    if not (ROOT / "docs/ux/contracts/API_CHANGES.md").exists() or not (ROOT / "docs/ux/contracts/SHARED_COMPONENTS.md").exists():
        print("FAIL: contract docs missing (API_CHANGES.md / SHARED_COMPONENTS.md); run doctor")
        return 1
    routes, missing_doc = routes_missing()
    print(f"rust routes: {len(routes)}; not named in API_CHANGES.md: {len(missing_doc)}")
    [print(" ", r) for r in missing_doc[:30]]
    comps, undoc = shell_undoc()
    print(f"shell components: {len(comps)}; not in SHARED_COMPONENTS.md: {len(undoc)}")
    [print(" ", c) for c in undoc]
    return cmd_env(args)


def cmd_git(args):
    failed = 0
    for cmd in [["git", "branch", "--show-current"], ["git", "status", "--porcelain"],
                ["git", "diff", "--stat"], ["git", "diff", "--cached", "--stat"], ["git", "worktree", "list"]]:
        try:
            r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
        except OSError as e:
            print(f"$ {' '.join(cmd)} FAIL cannot run: {e}"); failed += 1; continue
        lines = r.stdout.splitlines()
        print(f"$ {' '.join(cmd)} ({len(lines)} lines)")
        [print(" ", l[:200]) for l in lines[:30]]
        if r.returncode != 0:
            print(f" FAIL exit={r.returncode} {r.stderr.strip()[:200]}"); failed += 1
    return 1 if failed else 0


def cmd_inventory(args):
    counts = Counter()
    sizes = []
    for base in ["src", "backend/src", "docs"]:
        for p in walk(base):
            try:
                size = p.stat().st_size
            except OSError:
                continue  # vanished between walk and stat (dev servers write the tree)
            counts[p.suffix or "(none)"] += 1
            sizes.append((size, str(p.relative_to(ROOT))))
    print("by_ext:", dict(counts.most_common(15)))
    print("largest:")
    [print(f" {s:>8} {n}") for s, n in sorted(sizes, reverse=True)[:10]]
    return 0


def cmd_data(args):
    if not getattr(args, "file", None):
        print("need --file <csv|json>"); return 2
    try:
        p = safe_repo_path(args.file, allow_env_example=True)
    except ValueError as e:
        print(f"refused: {e}"); return 2
    if not p.is_file():
        print(f"not a file: {args.file}"); return 2
    if p.stat().st_size > MAX_DATA_BYTES:
        print(f"refused: {p.stat().st_size} bytes > {MAX_DATA_BYTES} cap (summarize upstream first)"); return 2
    try:
        if p.suffix == ".json":
            data = json.loads(p.read_text(errors="ignore"))
            if isinstance(data, dict):
                print(f"json object keys: {sorted(data)[:20]}")
                for k in sorted(data)[:20]:
                    v = data[k]
                    desc = f"list[{len(v)}]" if isinstance(v, list) else f"dict[{len(v)}]" if isinstance(v, dict) else str(v)[:80]
                    print(f" {k}: {desc}")
            else:
                rows = data if isinstance(data, list) else [data]
                sample = rows[:1000]
                print(f"json rows: {len(rows)} (sampled {len(sample)}); keys: {sorted({k for r in sample if isinstance(r, dict) for k in r})[:20]}")
                for k in sorted({k for r in sample if isinstance(r, dict) for k in r})[:20]:
                    print(f" {k}: {Counter(str(r.get(k) or '')[:40] for r in sample if isinstance(r, dict)).most_common(5)}")
        else:
            with p.open(newline="", errors="replace") as fh:
                reader = csv.DictReader(fh)
                rows = []
                for row in reader:
                    rows.append(row)
                    if len(rows) >= MAX_DATA_ROWS:
                        break
                truncated = len(rows) >= MAX_DATA_ROWS
                fields = reader.fieldnames or []  # capture inside `with`: empty file reads header lazily, closed handle would raise
            print(f"csv rows: {len(rows)}{' (capped)' if truncated else ''}; cols: {fields[:20]}")
            for k in fields[:20]:
                print(f" {k}: {Counter(str(r.get(k) or '')[:40] for r in rows).most_common(5)}")
    except (OSError, ValueError, csv.Error, RecursionError) as e:
        print(f"error reading {args.file}: {e}"); return 2
    return 0


def cmd_scaffold(args):
    name, kind = getattr(args, "name", "Example"), getattr(args, "kind", "page")
    if kind in {"page", "test"} and not re.fullmatch(r"[A-Z][A-Za-z0-9]*", name):
        print(f"refused: --name must be PascalCase for kind {kind}: {name!r}"); return 2
    if kind == "route" and not re.fullmatch(r"[a-z][a-z0-9-]*", name):
        print(f"refused: --name must be kebab-case for kind route: {name!r}"); return 2
    tpl = {
        "page": f"import {{ PageHeader }} from '@/components/shell/PageHeader'\n// TODO: ...\nexport default function {name}Page() {{\n  return <main><PageHeader title=\"{name}\" /></main>\n}}\n",
        "route": f"// TODO: enforce RBAC server-side; additive contract only.\nexport async function GET() {{ return Response.json({{}}) }}\n",
        "test": f"import {{ describe, it, expect }} from 'vitest'\ndescribe('{name}', () => {{ it.todo('add case') }})\n",
    }
    if kind not in tpl:
        print("--kind must be page|route|test"); return 2
    print(tpl[kind])
    out = getattr(args, "out", None)
    if out:
        try:
            dest = safe_repo_path(out)
        except ValueError as e:
            print(f"refused: {e}"); return 2
        if dest.exists():
            print(f"refuse overwrite: {out}"); return 1
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(tpl[kind]); print(f"wrote {dest.relative_to(ROOT)}")
    return 0


def cmd_codemod(args):
    old, new = getattr(args, "old", None), getattr(args, "new", None)
    if not old:
        print("need --old A --new B"); return 2
    if not new:
        print("refused: --new must be non-empty (empty replacement corrupts code; use explicit edit)"); return 2
    if getattr(args, "write", False) and not getattr(args, "force", False):
        try:
            r = subprocess.run(["git", "status", "--porcelain", "--", "src", "backend/src", "docs"],
                               cwd=ROOT, capture_output=True, text=True)
        except OSError as e:
            print(f"refused --write: cannot run git status ({e}); fail closed, pass --force to override")
            return 1
        if r.returncode != 0:
            print(f"refused --write: git status failed exit={r.returncode} (fail closed; pass --force to override)")
            return 1
        if r.stdout.strip():
            print("refused --write on dirty tree (scanned dirs modified). Commit/stash first, or pass --force.")
            print(r.stdout[:800])
            return 1
    files = [p for base in ["src", "backend/src", "docs"] for p in walk(base, TEXT_EXTS)]
    total, skipped, shown, samples = 0, 0, 0, []
    pat = re.compile(r"\b" + re.escape(old) + r"\b") if getattr(args, "word", False) else None
    for p in files:
        try:
            t = p.read_bytes().decode("utf-8")  # strict: never silently strip bytes on write
        except (UnicodeDecodeError, OSError):  # non-UTF8, or vanished mid-scan
            skipped += 1
            continue
        if pat:
            n = len(pat.findall(t))
            new_t = pat.sub(lambda _m: new, t) if (n and getattr(args, "write", False)) else t  # lambda: literal new, no \1 group-ref crash
        else:
            n = t.count(old)
            new_t = t.replace(old, new) if (n and getattr(args, "write", False)) else t
        if n:
            total += n
            if shown < 50:
                print(f"{p.relative_to(ROOT)}: {n}"); shown += 1
            if len(samples) < 5:
                for line in t.splitlines():
                    if old in line:
                        samples.append(f"{p.relative_to(ROOT)}: {line.strip()[:100]} -> {line.strip().replace(old, new)[:100]}")
                        break
            if new_t != t:
                p.write_bytes(new_t.encode("utf-8"))
    if total > shown:
        print(f"... and {total - shown} more replacements in later files (capped listing)")
    [print(" sample:", s) for s in samples]
    if skipped:
        print(f"skipped non-UTF8 files: {skipped}")
    print(f"total replacements: {total} ({'written' if getattr(args, 'write', False) else 'dry-run, use --write (clean tree or --force)'})")
    return 0


RUNNERS = {"verify": cmd_verify, "audit": cmd_audit, "sync": cmd_sync, "env": cmd_env, "git": cmd_git,
           "inventory": cmd_inventory, "data": cmd_data, "scaffold": cmd_scaffold, "codemod": cmd_codemod}

CRITICAL_PATHS = ["DESIGN.md", "UX_GUIDELINES.md", "GLOSSARY.md", ".env.example", "backend/Cargo.toml",
                  "docs/ux/contracts/API_CHANGES.md", "docs/ux/contracts/SHARED_COMPONENTS.md", "scripts/test-backend.sh"]
NPM_COVERED = {"lint", "typecheck", "test", "test:backend", "test:integration", "test:e2e", "build"}


def _doctor_checks():
    fail, warn = [], []
    if sys.version_info < (3, 9):
        fail.append(f"python {sys.version} < 3.9")
    try:
        tasks = load()
        fail += check_catalog(tasks)
    except Exception as e:
        fail.append(f"catalog: {e}"); tasks = []
    missing_critical = [p for p in CRITICAL_PATHS if not (ROOT / p).exists()]
    fail += [f"missing path: {p}" for p in missing_critical]
    pkg_text = ""
    try:
        pkg_text = (ROOT / "package.json").read_text()
        scripts = json.loads(pkg_text)["scripts"]
        fail += [f"package.json script gone (verify runner needs it): {s}" for s in ["lint", "typecheck", "test", "build"] if s not in scripts]
        warn += [f"uncovered npm script '{s}': classify it, add catalog entry if deterministic+repeated"
                 for s in scripts if s not in NPM_COVERED and not s.startswith(("dev", "start", "db:"))]
    except Exception as e:
        fail.append(f"package.json: {e}")
    def guard(fn, label, critical):
        if label in missing_critical:
            return
        try:
            fn()
        except Exception as e:
            (fail if critical else warn).append(f"{label}: {e}")
    def check_routes():
        routes, missing = routes_missing()
        if missing:
            warn.append(f"{len(missing)}/{len(routes)} rust routes not in API_CHANGES.md (run sync; check naming false-positives)")
    def check_shell():
        _, undoc = shell_undoc()
        if undoc:
            warn.append(f"shell components not in SHARED_COMPONENTS.md: {undoc}")
    def check_env():
        ex, used = env_keys()
        if used - ex:
            warn.append(f"env keys used but not in .env.example: {sorted(used - ex)}")
    guard(check_routes, "docs/ux/contracts/API_CHANGES.md", False)
    guard(check_shell, "docs/ux/contracts/SHARED_COMPONENTS.md", False)
    guard(check_env, ".env.example", False)
    covered_text = pkg_text + CATALOG.read_text() if CATALOG.exists() else pkg_text
    for p in sorted((ROOT / "scripts").iterdir()):
        if p.is_file() and p.name not in {"automate.py", "test_automate.py"} and p.name not in covered_text:
            warn.append(f"new script not registered in catalog: scripts/{p.name} — classify it (or run upgrade)")
    doc = ROOT / "docs/AUTOMATION.md"
    if doc.exists() and tasks:
        doc_text = doc.read_text()
        doc_ids = re.findall(r"^\| \*\*\w+\*\* \| `([^`]+)`", doc_text, re.M)
        cat_ids = {t["id"] for t in tasks}
        warn += [f"catalog id missing from docs/AUTOMATION.md table: {i} (run report/upgrade)" for i in cat_ids - set(doc_ids)]
        warn += [f"stale id in docs/AUTOMATION.md table (not in catalog): {i} (run report/upgrade)" for i in set(doc_ids) - cat_ids]
    return tasks, fail, warn


def cmd_doctor(args):
    """FAIL = system/catalog broken (exit 1). WARN = drift after system changes (exit 0, fix listed)."""
    tasks, fail, warn = _doctor_checks()
    [print("FAIL", f) for f in fail]
    [print("WARN", w) for w in warn]
    meta = catalog_data() if CATALOG.exists() else {}
    print(f"doctor: {len(fail)} FAIL, {len(warn)} WARN, {len(tasks)} tasks (catalog schema={meta.get('schema')} version={meta.get('version')})")
    if warn:
        print("to upgrade: python3 scripts/automate.py upgrade  (auto-fixes report + registers new scripts; docs/env debt listed for agent)")
    return 1 if fail else 0


UPGRADE_LOCK = ROOT / "test-results/automation-upgrade.lock"  # test-results/ is gitignored


@contextmanager
def _upgrade_lock():
    """Serialize concurrent upgrades: second waiter re-reads fresh catalog after acquiring, so no lost placeholder update."""
    if fcntl is None:
        yield
        return
    UPGRADE_LOCK.parent.mkdir(parents=True, exist_ok=True)
    fh = UPGRADE_LOCK.open("w")
    try:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)  # blocking
        yield
    finally:
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        fh.close()


def cmd_upgrade(args):
    with _upgrade_lock():
        return _cmd_upgrade_impl(args)


def _cmd_upgrade_impl(args):
    """Auto-upgrade mechanical drift; surface judgment drift for the agent. Idempotent. Caller holds _upgrade_lock."""
    print("== upgrade: report ==")
    cmd_report(args)
    data, tasks = catalog_data(), load()
    ids = {t["id"] for t in tasks}
    pkg_text = (ROOT / "package.json").read_text() if (ROOT / "package.json").exists() else ""
    covered_text = pkg_text + CATALOG.read_text()
    added = []
    def placeholder(kind, name, slug_src):
        slug = re.sub(r"[^a-z0-9]+", "-", slug_src.lower()).strip("-")[:40] or "x"
        tid = f"{kind}-{slug}"
        if tid in ids:
            return
        ids.add(tid)
        added.append({
            "id": tid, "title": f"Auto-registered {kind} '{name}' (upgrade placeholder; agent must classify + add runner or route)",
            "route": "hybrid", "deterministic": False, "repeat": "med", "judgment": True, "risk": "med",
            "command": "classify manually, then update catalog entry",
            "input": name, "output": "TBD by classifying agent",
            "examples": [name],
        })
    for p in sorted((ROOT / "scripts").iterdir()):
        if p.is_file() and p.name not in {"automate.py", "test_automate.py"} and p.name not in covered_text:
            placeholder("script", f"scripts/{p.name}", p.name)  # full filename: a.sh/a.ts must not collide on stem
    try:
        scripts = json.loads(pkg_text)["scripts"] if pkg_text else {}
    except Exception:
        scripts = {}
    for s in scripts:
        if s not in NPM_COVERED and not s.startswith(("dev", "start", "db:")):
            placeholder("npm", f"npm:{s}", s)
    if added:
        data["tasks"] = tasks + added
        _write_atomic(CATALOG, json.dumps(data, indent=2) + "\n")
        print(f"registered {len(added)} placeholder(s): {[a['id'] for a in added]}")
        cmd_report(args)
    else:
        print("no new scripts/npm scripts to register")
    # docs/env debt cannot be auto-written honestly: surface as pending actions
    actions = []
    try:
        _, missing = routes_missing()
        if missing:
            actions.append({"kind": "document-routes", "count": len(missing), "items": missing[:50],
                            "action": "agent: document in docs/ux/contracts/API_CHANGES.md or rename to match"})
    except Exception as e:
        actions.append({"kind": "document-routes", "action": f"check failed: {e}"})
    try:
        _, undoc = shell_undoc()
        if undoc:
            actions.append({"kind": "document-components", "items": undoc,
                            "action": "agent: document in docs/ux/contracts/SHARED_COMPONENTS.md"})
    except Exception as e:
        actions.append({"kind": "document-components", "action": f"check failed: {e}"})
    try:
        ex, used = env_keys()
        if used - ex:
            actions.append({"kind": "document-env", "items": sorted(used - ex),
                            "action": "agent: add key names (never values) to .env.example"})
    except Exception as e:
        actions.append({"kind": "document-env", "action": f"check failed: {e}"})
    _write_atomic(PENDING, json.dumps({"generated_by": "automate.py upgrade", "actions": actions}, indent=2) + "\n")
    print(f"pending actions written: {PENDING.relative_to(ROOT)} ({len(actions)} kinds)")
    [print(f" ACTION [{a['kind']}]: {a.get('action')}") for a in actions]
    errs = check_catalog(load())
    [print("FAIL", e) for e in errs]
    print("upgrade: selftest-equivalent " + ("FAIL" if errs else "PASS"))
    return 1 if errs else 0


def cmd_auto(args):
    """One-shot: classify free, then run the python part. LLM/HYBRID judgment parts are NOT done here."""
    r = classify(args.text)
    print(f"route: {r['route'].upper()} | {r['why']}")
    if r["closest"]:
        print(f"closest: {r['closest']['id']} — {r['closest']['title']}")
    if r["route"] == "llm" or not r["closest"]:
        print("no script: use LLM agent for the judgment part only; do not hand-do deterministic sub-steps it flags")
        return 0
    if r["route"] == "hybrid" and (r["closest"]["route"] != "python" or r.get("strength", 0) < 3):
        print(f"hybrid: run the python finder yourself ({r['closest']['command']}), then LLM acts on summary only")
        return 0
    cmd = r["closest"]["command"] or ""
    parts = cmd.split()
    if len(parts) < 2 or parts[0] != "run" or parts[1] not in RUNNERS:
        print(f"hybrid: run its python finder first, then LLM decides. catalog command: {cmd or '(llm agent)'}")
        return 0
    if parts[1] == "data" and not getattr(args, "file", None):
        print("data runner needs --file <repo-relative csv|json>"); return 2
    if parts[1] == "codemod" and not getattr(args, "write", False):
        print("codemod is high-risk: dry-run only (pass --write explicitly to apply)")
    return RUNNERS[parts[1]](args)


def cmd_list(args):
    for t in load():
        if getattr(args, "route", None) and t["route"] != args.route:
            continue
        print(f"[{t['route']:6}] {t['id']:26} det={str(t['deterministic']):5} repeat={t['repeat']:4} risk={t['risk']:4} {t['command'] or '(llm agent, no script)'}")
    return 0


def cmd_show(args):
    for t in load():
        if t["id"] == args.id:
            print(json.dumps(t, indent=2)); return 0
    print(f"unknown id: {args.id} (try list)"); return 1


def cmd_run(args):
    if args.task in RUNNERS:
        return RUNNERS[args.task](args)
    for t in load():
        if t["id"] == args.task:
            parts = (t["command"] or "").split()
            if t["route"] == "python" and len(parts) >= 2 and parts[0] == "run" and parts[1] in RUNNERS:
                return RUNNERS[parts[1]](args)
            print(f"{t['id']} is {t['route'].upper()}: {t['command'] or 'use LLM agent'}")
            print(f"input: {t['input']}\noutput: {t['output']}")
            return 2
    print(f"unknown: {args.task} (try list)"); return 1


def cmd_classify(args):
    r = classify(args.text)
    print(f"route: {r['route'].upper()}")
    print(f"why:   {r['why']}")
    if r["closest"]:
        print(f"closest: {r['closest']['id']} — {r['closest']['title']}")
        print(f"next:  {r['command'] or 'LLM agent (no script)'}")
    return 0


def cmd_report(args):
    # shortcut: report takes no upgrade lock (upgrade already holds it when calling; a second flock fd would self-deadlock).
    # Atomic write prevents corruption; a racing report/upgrade can only leave a stale table, which doctor flags.
    tasks = load()
    lines = ["| Route | Task | Deterministic | Repeat | Judgment | Risk | Command |",
             "|---|---|---|---|---|---|---|"]
    for route in ["python", "hybrid", "llm"]:
        for t in [x for x in tasks if x["route"] == route]:
            cmd = (t["command"] or "—").replace("|", "\\|")
            title = t["title"].replace("|", "\\|").replace("`", "'")
            lines.append(f"| **{route.upper()}** | `{t['id']}` {title} | {t['deterministic']} | {t['repeat']} | {t['judgment']} | {t['risk']} | `{cmd}` |")
    table = "\n".join(lines)
    counts = Counter(t["route"] for t in tasks)
    header = f"<!-- generated by scripts/automate.py report; catalog: scripts/automation/catalog.json -->\npython={counts['python']} hybrid={counts['hybrid']} llm={counts['llm']}\n\n"
    doc = ROOT / "docs/AUTOMATION.md"
    text = doc.read_text() if doc.exists() else ""
    block = f"<!-- BEGIN GENERATED -->\n{header}{table}\n<!-- END GENERATED -->"
    if "<!-- BEGIN GENERATED -->" in text:
        text = re.sub(r"<!-- BEGIN GENERATED -->.*?<!-- END GENERATED -->", lambda m: block, text, flags=re.S)
    else:
        text += f"\n{block}\n"
    _write_atomic(doc, text)
    print(f"wrote docs/AUTOMATION.md python={counts['python']} hybrid={counts['hybrid']} llm={counts['llm']}")
    return 0


def cmd_selftest(args):
    errs = check_catalog(load())  # explicit check: `assert` is stripped under python -O
    if errs:
        [print("FAIL", e) for e in errs]
        return 1
    print(f"selftest PASS ({len(load())} tasks)"); return 0


def _runner_args(sp):
    sp.add_argument("--dry-run", action="store_true"); sp.add_argument("--file"); sp.add_argument("--kind", default="page")
    sp.add_argument("--name", default="Example"); sp.add_argument("--old"); sp.add_argument("--new"); sp.add_argument("--out")
    sp.add_argument("--write", action="store_true"); sp.add_argument("--force", action="store_true"); sp.add_argument("--word", action="store_true")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    s = p.add_subparsers(dest="cmd", required=True)
    for name in ["report", "selftest", "doctor", "upgrade"]:
        s.add_parser(name)
    sp = s.add_parser("list"); sp.add_argument("--route", choices=["python", "hybrid", "llm"])
    sp = s.add_parser("classify"); sp.add_argument("text")
    sp = s.add_parser("show"); sp.add_argument("id")
    sp = s.add_parser("run"); sp.add_argument("task"); _runner_args(sp)
    sp = s.add_parser("auto"); sp.add_argument("text"); _runner_args(sp)
    args = p.parse_args()
    return {"list": cmd_list, "classify": cmd_classify, "show": cmd_show, "run": cmd_run, "auto": cmd_auto,
            "doctor": cmd_doctor, "upgrade": cmd_upgrade, "report": cmd_report, "selftest": cmd_selftest}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
