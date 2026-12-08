import os

import uvicorn


if __name__ == "__main__":
    os.environ["RECUE_DEV_ADMIN"] = "1"
    uvicorn.run("backend.main:app", host="127.0.0.1", port=8000)
