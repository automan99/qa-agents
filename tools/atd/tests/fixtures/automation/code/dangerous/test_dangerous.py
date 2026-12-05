import os
import subprocess

from conftest import case


@case(case_id="TC-BAD-002")
def test_dangerous_calls():
    os.system("echo hi")
    subprocess.run(["echo", "hi"])
    eval("1 + 1")
    exec("value = 1")
