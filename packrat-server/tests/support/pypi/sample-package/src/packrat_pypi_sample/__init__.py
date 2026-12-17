# this sample library proves that pip installed the bytes published through PackRat.
# the class gives the smoke test a small public method to call after installation.


# ======================================================================================================================
class Greeting:

    # return a fixed message so the test can check the installed package's behavior.
    # ------------------------------------------------------------------------------------------------------------------
    def message(self) -> str:
        return "Hello from a Python package stored in PackRat."
