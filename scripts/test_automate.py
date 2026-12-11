import importlib.util, pathlib, subprocess, sys, types, unittest
from unittest import mock

_spec = importlib.util.spec_from_file_location("automate", pathlib.Path(__file__).with_name("automate.py"))
m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(m)
NS = lambda **kw: types.SimpleNamespace(**kw)


class TestAutomate(unittest.TestCase):
    def test_classify(self):
        self.assertEqual(m.classify("run lint and typecheck")["route"], "python")
        self.assertEqual(m.classify("diagnose why login fails, root cause")["route"], "llm")
        self.assertEqual(m.classify("fix lint errors")["route"], "hybrid")
        self.assertEqual(m.classify("fix the build")["route"], "hybrid")  # action verb beats keyword build
        self.assertEqual(m.classify("scan for security vulnerabilities")["route"], "hybrid")  # not PYTHON
        self.assertEqual(m.classify("xyzzy frobnicate")["route"], "hybrid")
        self.assertEqual(m.classify("rename term across repo")["route"], "python")  # catalog-match fallback

    def test_classify_word_boundaries(self):
        # "account" contains "count": must not route to file-inventory/count task
        r = m.classify("review account dashboard ux design")
        self.assertNotEqual(r["closest"]["id"] if r["closest"] else None, "file-inventory")

    def test_catalog(self):
        tasks = m.load()
        self.assertEqual(len({t["id"] for t in tasks}), len(tasks))
        self.assertEqual(m.check_catalog(tasks), [])
        bad = [dict(tasks[0], command="run")]  # 1-word command: must error, not IndexError
        self.assertTrue(m.check_catalog(bad))

    def test_selfaudit_regressions(self):
        self.assertNotEqual(m.classify("build a landing page for students")["route"], "python")  # bare 'build' keyword
        self.assertEqual(m.classify("count rows by status")["closest"]["id"], "data-transform")  # exact phrase beats word overlap
        bad = [dict(m.load()[0], id="x", route="hybrid", command="run bogus")]
        self.assertTrue(m.check_catalog(bad))  # hybrid unknown runner caught
        # catalog_data must raise even under -O semantics: explicit RuntimeError, schema mismatch
        p = m.ROOT / "scripts/_badcat.json"
        orig = m.CATALOG
        try:
            p.write_text('{"schema": 99, "tasks": []}')
            m.CATALOG = p
            with self.assertRaises(RuntimeError):
                m.catalog_data()
        finally:
            m.CATALOG = orig; p.unlink(missing_ok=True)
        # empty CSV: header read inside closed-file guard
        e = m.ROOT / "scripts/_empty.csv"
        try:
            e.write_text("")
            self.assertEqual(m.cmd_data(NS(file="scripts/_empty.csv")), 0)
        finally:
            e.unlink(missing_ok=True)
        # codemod --word write with backslash in --new: literal replacement, no group-ref crash
        f = m.ROOT / "docs/_codemod_test.md"
        try:
            f.write_text("ZZZWORD here\n")
            self.assertEqual(m.cmd_codemod(NS(old="ZZZWORD", new=r"X\1Y", write=True, force=True, word=True)), 0)
            self.assertEqual(f.read_text(), "X\\1Y here\n")
        finally:
            f.unlink(missing_ok=True)

    def test_breaker_dependency_failures(self):
        self.assertEqual(m.run_cmd(["definitely-not-a-real-cmd-xyz123"]), 1)  # missing binary: FAIL, no traceback
        fail = subprocess.CompletedProcess([], 128, "", "fatal")
        with mock.patch.object(m.subprocess, "run", return_value=fail):
            self.assertEqual(m.cmd_git(NS()), 1)  # git failure must not report success
            self.assertEqual(m.cmd_codemod(NS(old="x", new="y", write=True, force=False, word=False)), 1)  # guard fails closed
        p = m.ROOT / "scripts/_atomic.txt"
        try:
            m._write_atomic(p, "ok\n")
            self.assertEqual(p.read_text(), "ok\n")
            self.assertFalse(pathlib.Path(str(p) + ".tmp").exists())
        finally:
            p.unlink(missing_ok=True)

    def test_concurrent_upgrade_serialized(self):
        if m.fcntl is not None:  # lock actually held: second non-blocking flock must fail
            with m._upgrade_lock():
                fh = m.UPGRADE_LOCK.open("w")
                try:
                    with self.assertRaises(OSError):
                        m.fcntl.flock(fh.fileno(), m.fcntl.LOCK_EX | m.fcntl.LOCK_NB)
                finally:
                    fh.close()
        procs = [subprocess.Popen([sys.executable, "scripts/automate.py", "upgrade"], cwd=m.ROOT,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(2)]
        for p in procs:
            _, err = p.communicate(timeout=180)
            self.assertEqual(p.returncode, 0, err)
        self.assertEqual(m.check_catalog(m.load()), [])  # no duplicate ids from racing writers

    def test_round2_breaker(self):
        f = m.ROOT / "scripts/_huge.csv"  # field > csv module 128KB limit: graceful rc2, no traceback
        try:
            f.write_text("a,b\n" + "x" * 200000 + ",1\n")
            self.assertEqual(m.cmd_data(NS(file="scripts/_huge.csv")), 2)
        finally:
            f.unlink(missing_ok=True)
        dest = m.ROOT / "scripts/_race_out.txt"  # concurrent atomic writers: unique temps, no collisions
        payloads = [f"CONTENT-{i}-" + "x" * 5000 for i in range(4)]
        code = ("import importlib.util,pathlib,sys; "
                "s=importlib.util.spec_from_file_location('a',pathlib.Path('scripts/automate.py')); "
                "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
                "m._write_atomic(pathlib.Path('scripts/_race_out.txt'), sys.argv[1])")
        try:
            procs = [subprocess.Popen([sys.executable, "-c", code, pl], cwd=m.ROOT,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for pl in payloads]
            for p in procs:
                _, err = p.communicate(timeout=120)
                self.assertEqual(p.returncode, 0, err)
            self.assertIn(dest.read_text(), payloads)  # one intact payload wins, never interleaved/corrupt
        finally:
            for x in (m.ROOT / "scripts").glob("_race_out*"):
                x.unlink(missing_ok=True)

    def test_doctor_and_auto_mapping(self):
        self.assertEqual(m.cmd_doctor(NS()), 0)  # WARN ok, FAIL not
        self.assertEqual(m.classify("run lint and typecheck")["closest"]["id"], "verify-checklist")

    def test_normalize_rc(self):
        self.assertEqual(m.normalize_rc(0), 0)
        self.assertEqual(m.normalize_rc(-9), 1)  # signal kill must not mask as pass
        self.assertEqual(m.normalize_rc(2), 1)

    def test_data_safety(self):
        self.assertEqual(m.cmd_data(NS(file=".env")), 2)          # secret path blocked
        self.assertEqual(m.cmd_data(NS(file="/etc/hostname")), 2)  # traversal blocked
        self.assertEqual(m.cmd_data(NS(file=None)), 2)

    def test_data_ragged_csv(self):
        p = m.ROOT / "scripts/_tmp_test_data.csv"
        try:
            p.write_text("a,b\n1\n2,3\n")
            self.assertEqual(m.cmd_data(NS(file="scripts/_tmp_test_data.csv")), 0)  # None cells no crash
        finally:
            p.unlink(missing_ok=True)

    def test_scaffold(self):
        self.assertEqual(m.cmd_scaffold(NS(kind="page", name="Bad Name", out=None)), 2)
        self.assertEqual(m.cmd_scaffold(NS(kind="page", name="Good", out="../evil.tsx")), 2)  # traversal blocked
        self.assertEqual(m.cmd_scaffold(NS(kind="page", name="Good", out=None)), 0)  # named PageHeader import

    def test_codemod_guards(self):
        self.assertEqual(m.cmd_codemod(NS(old="zzz-no-match-xyz", new="x", write=True, force=True, word=False)), 0)
        self.assertEqual(m.cmd_codemod(NS(old="x", new="", write=False, force=False, word=False)), 2)  # empty new blocked


if __name__ == "__main__":
    unittest.main()
