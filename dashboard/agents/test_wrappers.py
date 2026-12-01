import os, subprocess, sys, tempfile, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
PROBE = ('import os,sys\nprint("|".join(os.environ.get(k,"") for k in ("TRADER_PAPER_DIR","TRADER_MEMORY_DIR","TRADER_PHIL_PM_DIR")))\n'
         'sys.exit(int(sys.argv[1]) if len(sys.argv)>1 else 0)\n')
CASES = [  # wrapper, target relpath, expected (paper, memory, pm) relative to root
    ("phil/paper.py", ("trader-paper", "paper.py"), ("paper-phil", "memory-phil", "")),
    ("phil/memory.py", ("trading-memory", "memory.py"), ("paper-phil", "memory-phil", "")),
    ("philpm/phil_pm.py", ("phil-polymarket", "phil_pm.py"), ("paper-phil-pm-none", "memory-phil-pm", "phil-pm")),
    ("philpm/memory.py", ("trading-memory", "memory.py"), ("paper-phil-pm-none", "memory-phil-pm", "phil-pm")),
]
class WrapperTests(unittest.TestCase):
    def run_case(self, wrapper, target, args):
        root = tempfile.mkdtemp()
        d = os.path.join(root, ".claude", "skills", target[0]); os.makedirs(d)
        with open(os.path.join(d, target[1]), "w") as f: f.write(PROBE)
        env = dict(os.environ, OTD_AGENT_ROOT=root, TRADER_PAPER_DIR="/wrong/paper", TRADER_MEMORY_DIR="/wrong/mem", TRADER_PHIL_PM_DIR="/wrong/pm")
        r = subprocess.run([sys.executable, os.path.join(HERE, wrapper)] + args, env=env, capture_output=True, text=True)
        return root, r
    def test_pins_own_dirs_and_exit_code(self):
        for wrapper, target, (p, m, pm) in CASES:
            root, r = self.run_case(wrapper, target, ["7"])
            self.assertEqual(r.returncode, 7, wrapper)
            got = r.stdout.strip().split("|")
            for g, exp in zip(got, (p, m, pm)):
                if exp: self.assertEqual(os.path.normpath(g), os.path.normpath(os.path.join(root, "trader", exp)), wrapper)
            if not pm: self.assertEqual(got[2], "/wrong/pm")  # untouched by Phil's paper wrappers
    def test_zero_exit(self):
        _, r = self.run_case("phil/paper.py", ("trader-paper", "paper.py"), [])
        self.assertEqual(r.returncode, 0)
    def test_pm_creates_empty_paper_dir(self):
        root, _ = self.run_case("philpm/phil_pm.py", ("phil-polymarket", "phil_pm.py"), [])
        self.assertTrue(os.path.isdir(os.path.join(root, "trader", "paper-phil-pm-none")))
if __name__ == "__main__": unittest.main()
