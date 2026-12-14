"""Build two local, credential-free pilot packages from the exact Societyer settings URL."""
from pathlib import Path
import argparse
import re
import subprocess
from urllib.parse import urlsplit

BASE = Path(__file__).resolve().parent
def plugin_name(url):
    return "societyer-" + urlsplit(url).path.split("/")[2]

SCOPES = ["society:read", "meetings:read", "tasks:read", "deadlines:read", "filings:read"]

def parse_address(value):
    url = urlsplit(value)
    if not (url.scheme == "https" and url.hostname and url.netloc == url.hostname
            and re.fullmatch(r"[A-Za-z0-9.-]+", url.hostname)
            and re.fullmatch(r"/mcp/(?:board|full)(?:/[A-Za-z0-9.-]+)?", url.path)
            and value == "https://" + url.netloc + url.path):
        raise argparse.ArgumentTypeError("Use the exact HTTPS Societyer Board or Full endpoint, without credentials, query or fragment.")
    return value

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", type=parse_address)
    parser.add_argument("--out",default="pilot",type=Path)
    parser.add_argument("--client",choices=["dcr","cimd"],default="cimd")
    args = parser.parse_args()
    subprocess.run(["npm", "run", "build:plugins", "--", "--url", args.url,
                    "--out", str(args.out.resolve()), "--client", args.client],
                   cwd=BASE.parents[1], check=True)
