"""Manage a private book. An unreadable book is never reported as an unnamed address."""

import argparse
import json
import os
import sqlite3
import sys
import tempfile
import urllib.error
import urllib.request
from http.client import HTTPException
from itertools import chain
from pathlib import Path
from urllib.parse import urlsplit

from .data import (
    ADDRESS,
    CHAIN,
    MAX_CHANGES,
    MAX_TAGS,
    InvalidBook,
    clean_description,
    clean_tag,
    readable,
)
from .keys import KEY, LOOPBACK, Unconfigured, parse_link, validated_book_url
from .keys import main as manage_keys

PROG = "0xtagger"
TIMEOUT = 10

# Mirrors extension/networks.js. A record names its own scope; this only makes
# that scope readable.
CHAINS = {
    "1": "Ethereum", "10": "Optimism", "56": "BNB Chain", "100": "Gnosis",
    "137": "Polygon", "8453": "Base", "42161": "Arbitrum", "11155111": "Sepolia",
}
# Mirrors SOURCE_NAMES in extension/shared.js.
SOURCES = {
    "safe:address-book": "Safe's address book",
    "safe:page": "Safe",
    "etherscan:page": "Etherscan",
    "styfi:page": "stYFI",
    "yrisk:page": "yRisk",
    "arkham:api": "Arkham",
    "agent": "Agent",
}

SOURCE = "agent"


def write_unconfirmed(status: int | None) -> bool:
    """A client-error response refuses the write, even when a proxy supplies the body."""
    return status is None or not 400 <= status < 500


class Unavailable(Exception):
    """The book could not be reached. Never 'this address has no tag'."""


class CliParser(argparse.ArgumentParser):
    def error(self, message):
        # Exit 2 means the book or a write reply failed, never malformed input.
        self.exit(1, f"{self.prog}: error: {message}\n")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A book that redirects is not the book we were pointed at."""

    def redirect_request(self, *args, **kwargs):
        return None


# ---------------------------------------------------------------------------
# Where the book is, and what may write to it
# ---------------------------------------------------------------------------

def private_link() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / "0xtagger" / "private-link"


def connection() -> tuple[str, str]:
    directory = os.environ.get("CREDENTIALS_DIRECTORY")
    url = os.environ.get("OXTAGGER_BOOK_URL")
    if bool(url) != bool(directory):
        raise Unconfigured("Set OXTAGGER_BOOK_URL together with a service credential in CREDENTIALS_DIRECTORY.")
    path = Path(directory) / "0xtagger-key" if directory else private_link()
    try:
        with path.open(encoding="utf-8") as source:
            # systemd can grant read access via an ACL reflected in the group mask.
            forbidden = 0o037 if directory else 0o077
            if os.name != "nt" and os.fstat(source.fileno()).st_mode & forbidden:
                raise Unconfigured(f"{path} is readable by others. Run chmod 600 on it.")
            value = source.read(8193)
    except FileNotFoundError:
        if directory:
            raise Unconfigured(f"Missing service key at {path}.") from None
        raise Unconfigured(f"No saved CLI connection at {path}. "
                           "Run '0xtagger connect' and paste your private link at the hidden prompt.") from None
    except (OSError, UnicodeError):
        raise Unconfigured(f"Cannot read {path}.") from None
    if directory:
        if not KEY.fullmatch(value.strip()):
            raise Unconfigured(f"Invalid book key at {path}.")
        return validated_book_url(url), value.strip()
    return parse_link(value)


# ---------------------------------------------------------------------------
# The shared transport
# ---------------------------------------------------------------------------

def request(url: str, *, token: str, method: str = "GET", body=None):
    """Return the HTTP status and the decoded API reply."""
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    # A local book or SSH forward must stay on this machine even when a
    # system HTTP proxy is configured.
    proxy = urllib.request.ProxyHandler({}) if urlsplit(url).hostname in LOOPBACK else urllib.request.ProxyHandler()
    opener = urllib.request.build_opener(NoRedirect, proxy)
    message = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with opener.open(message, timeout=TIMEOUT) as answer:
            return answer.status, json.load(answer)
    except urllib.error.HTTPError as error:
        # A refusal is an answer worth reading: a conflict carries what stands.
        try:
            return error.code, json.load(error)
        except (ValueError, RecursionError, HTTPException, OSError):
            if 400 <= error.code < 500:
                return error.code, None
            raise Unavailable(f"the book answered {error.code}") from error
    except (urllib.error.URLError, HTTPException, OSError) as error:
        raise Unavailable(f"{urlsplit(url).netloc or url} could not be reached") from error
    except (ValueError, RecursionError) as error:
        raise Unavailable("the book returned an unreadable reply") from error


def records_of(url: str, token: str) -> dict[str, dict[str, dict]]:
    status, body = request(url + "/tags", token=token)
    if status != 200:
        raise Unavailable(f"the book answered {status}")
    records = body.get("records") if isinstance(body, dict) else None
    if not isinstance(records, list):
        raise Unavailable("that is not a 0xtagger book")
    by_address = {}
    for record in records:
        if not readable(record):
            raise Unavailable("that is not a 0xtagger book")
        scopes = by_address.setdefault(record["address"], {})
        if record["scope"] in scopes:
            raise Unavailable("that is not a 0xtagger book")
        scopes[record["scope"]] = record
    return by_address


# ---------------------------------------------------------------------------
# connect
# ---------------------------------------------------------------------------

def read_link() -> tuple[str, str]:
    """A link is a credential. Never take it as a command-line argument."""
    import getpass
    import warnings

    try:
        with warnings.catch_warnings():
            # Do not let getpass fall back to echoing a secret.
            warnings.simplefilter("error", getpass.GetPassWarning)
            line = (getpass.getpass("Private link (hidden): ")
                    if sys.stdin.isatty() else sys.stdin.read(8193))
    except (getpass.GetPassWarning, EOFError, KeyboardInterrupt, OSError, UnicodeError):
        raise Unconfigured("No link read. Use a private terminal or pipe a link to '0xtagger connect'.") from None
    return parse_link(line)


def save_connection(url: str, key: str, replace: bool) -> None:
    path = private_link()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # A reader sees the complete old or new link, even during a switch.
    with tempfile.TemporaryDirectory(dir=path.parent) as stage:
        link = Path(stage) / path.name
        link.write_text(f"{url}#key={key}\n", encoding="utf-8")
        link.chmod(0o600)
        if replace:
            link.replace(path)
        else:
            os.link(link, path)


def connect(argv: list[str]) -> int:
    parser = CliParser(prog=f"{PROG} connect", allow_abbrev=False,
                       description="Verify a private server link and save it for the CLI. "
                                   "Paste at the hidden prompt or pipe a link on stdin.")
    parser.add_argument("--replace", action="store_true", help="replace an existing CLI connection after verification")
    # argparse's default usage errors echo malformed values, including links.
    if any(arg not in {"--replace", "--help", "-h"} for arg in argv):
        parser.error("Run '0xtagger connect' without the link, then paste it at the prompt.")
    args = parser.parse_args(argv)
    if os.environ.get("OXTAGGER_BOOK_URL") or os.environ.get("CREDENTIALS_DIRECTORY"):
        parser.error("Unset OXTAGGER_BOOK_URL and CREDENTIALS_DIRECTORY before configuring an interactive client.")
    try:
        if not args.replace and private_link().exists():
            parser.error("Already configured. Use '0xtagger connect --replace' to switch.")
        url, token = read_link()
        records = records_of(url, token)
        save_connection(url, token, args.replace)
    except Unconfigured as reason:
        parser.error(str(reason))
    except Unavailable as reason:
        print(f"{PROG}: {reason}. Check the server and key. Nothing saved.", file=sys.stderr)
        return 2
    except OSError as error:
        parser.error(f"Could not save the connection at {private_link()}: {error.strerror}")
    count = sum(map(len, records.values()))
    print(f"Connected to {url} · {count} record{'' if count == 1 else 's'}")
    return 0


# ---------------------------------------------------------------------------
# lookup
# ---------------------------------------------------------------------------

def scope_name(scope: str) -> str:
    if scope == "global":
        return "All networks"
    chain = scope[7:]
    return CHAINS.get(chain, f"Chain {chain}")


def short(address: str) -> str:
    return f"{address[:6]}…{address[-4:]}"


def entry(record: dict) -> dict:
    """The first tag is the one a website shows; the rest follow it."""
    return {
        "address": record["address"], "found": True,
        "label": record["tags"][0], "tags": record["tags"][1:],
        "scope": record["scope"], "scope_name": scope_name(record["scope"]),
        "source": record.get("source"),
        **({"description": record["description"]} if record.get("description") else {}),
    }


def read_lines(path: str | None):
    if not path:
        return
    try:
        if path == "-":
            # Files drop a leading BOM while decoding; a pipe needs the same.
            yield sys.stdin.readline().removeprefix("\ufeff")
            yield from sys.stdin
        else:
            with Path(path).open(encoding="utf-8-sig") as source:
                yield from source
    except UnicodeError:
        sys.exit(f"{PROG}: cannot read {path} as UTF-8")
    except OSError as error:
        sys.exit(f"{PROG}: cannot read {path}: {error.strerror}")


def addresses_from(path: str | None):
    """One or more addresses per line; blank lines and # comments skipped."""
    for line in read_lines(path):
        yield from line.split("#", 1)[0].split()


def normalize(values) -> list[str]:
    """Lowercased, in the order given, each one checked rather than assumed."""
    found = {}
    for value in values:
        if not ADDRESS.fullmatch(value):
            sys.exit(f"{PROG}: not a full Ethereum address: {value!r}")
        found[value.lower()] = None
    return list(found)


def look_up(records, address: str, chain: str | None) -> list[dict]:
    here = records.get(address, {})
    if chain:
        hit = here.get(f"eip155:{chain}") or here.get("global")
        if hit:
            return [entry(hit)]
    elif here:
        return [entry(here[scope]) for scope in sorted(here, key=lambda scope: scope != "global")]
    return [{"address": address, "found": False, "elsewhere": sorted(map(scope_name, here))}]


def search(records, text: str) -> list[dict]:
    wanted = text.casefold()
    hits = [record for scopes in records.values() for record in scopes.values()
            if any(wanted in tag.casefold() for tag in record["tags"])]
    return [entry(record) for record in
            sorted(hits, key=lambda record: record["tags"][0].casefold())]


def report(rows: list[dict], book: str, as_json: bool) -> None:
    if as_json:
        print(json.dumps({"book": book, "results": rows}, indent=2))
        return
    if not rows:
        print("No tag in your book matches that.")
        return
    names = [" · ".join([row["label"], *row["tags"]]) if row["found"] else "" for row in rows]
    width = max(map(len, names))
    for row, name in zip(rows, names, strict=True):
        line = f"{short(row['address'])}  "
        if not row["found"]:
            line += "— not in your book"
            if row["elsewhere"]:
                line += f" (named on {', '.join(row['elsewhere'])})"
        else:
            line += name.ljust(width)
            line += f"  {row['scope_name']}"
            if row["source"]:
                line += f"  from {SOURCES.get(row['source'], row['source'])}"
        print(line.rstrip())


def lookup(argv: list[str]) -> int:
    parser = CliParser(
        prog=f"{PROG} lookup", description="What your own book calls an Ethereum address.",
        epilog="Tags are your own labels, not verified identities.")
    parser.add_argument("address", nargs="*", help="one or more Ethereum addresses")
    parser.add_argument("--file", metavar="PATH",
                        help="read addresses from a file, or - for stdin")
    parser.add_argument("--find", metavar="TEXT", help="search your tags instead")
    parser.add_argument("--chain", metavar="ID",
                        help="prefer this chain's tag over the all-networks one")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)

    if args.chain and not CHAIN.fullmatch(args.chain):
        sys.exit(f"{PROG}: not a chain id: {args.chain!r}")
    if args.find and (args.address or args.file):
        sys.exit(f"{PROG}: --find searches your tags; give it no addresses")
    if not args.find and not args.address and not args.file:
        parser.print_help()
        return 0

    wanted = [] if args.find else normalize(chain(args.address, addresses_from(args.file)))

    try:
        book, token = connection()
        records = records_of(book, token)
    except Unconfigured as reason:
        sys.exit(f"{PROG}: {reason}")
    except Unavailable as reason:
        # Nothing about any address is printed: an outage must not be able to
        # read as an answer. With --json there is no `results` key at all.
        print(f"{PROG}: book unavailable: {reason}", file=sys.stderr)
        if args.json:
            print(json.dumps({"book": book, "unavailable": str(reason)}, indent=2))
        return 2

    rows = search(records, args.find) if args.find else [
        row for address in wanted for row in look_up(records, address, args.chain)]
    report(rows, book, args.json)
    return 0


# ---------------------------------------------------------------------------
# add
# ---------------------------------------------------------------------------

def named(text: str) -> tuple[str, str] | None:
    """One `ADDRESS=Tag` or `ADDRESS Tag`, or None for a blank or comment.

    A `#` only starts a comment at the start of a line. A name may contain one
    — `Curve DAO #1` is a tag, not a tag and a remark — and silently writing
    half of it would be worse than refusing the line.
    """
    text = text.strip()
    if not text or text.startswith("#"):
        return None
    # Only an equals sign beside the address separates it from the name.
    parts = text.split(None, 1)
    if "=" in parts[0]:
        address, _, tag = text.partition("=")
    else:
        address = parts[0]
        tag = parts[1].removeprefix("=") if len(parts) > 1 else ""
    tag = tag.strip()
    if not ADDRESS.fullmatch(address):
        sys.exit(f"{PROG}: not a full Ethereum address: {address!r}")
    if not tag:
        sys.exit(f"{PROG}: no name given for {address}")
    try:
        return address.lower(), clean_tag(tag)
    except ValueError as reason:
        sys.exit(f"{PROG}: {reason}")


def additions_from(values, scope: str) -> list[dict]:
    """Check and group every name before sending a single batch."""
    held: dict[str, dict[str, str]] = {}
    for value in values:
        pair = named(value)
        if pair is None:
            continue
        address, tag = pair
        tags = held.setdefault(address, {})
        tags.setdefault(tag.casefold(), tag)
        if len(held) > MAX_CHANGES:
            sys.exit(f"{PROG}: a batch carries at most {MAX_CHANGES} addresses")
        if len(tags) > MAX_TAGS:
            sys.exit(f"{PROG}: {address} has more than {MAX_TAGS} tags in one batch")
    # Release each address's folded names as its request row is built.
    additions = []
    for address in list(held):
        names = list(held.pop(address).values())
        additions.append({"address": address, "scope": scope, "tags": names, "source": SOURCE})
    return additions


def accounts_for(tags, new, present):
    """The two groups must partition the requested, case-insensitively unique tags."""
    if not isinstance(new, list) or not isinstance(present, list) or len(new) + len(present) != len(tags):
        return False
    reported = new + present
    return all(isinstance(tag, str) for tag in reported) and set(map(str.casefold, reported)) == set(map(str.casefold, tags))


def confirmed(result, addition) -> bool:
    if not isinstance(result, dict) or not isinstance(result.get("created"), bool):
        return False
    record = result.get("record")
    present = result.get("already_present_tags")
    return (readable(record)
            and all(result.get(k) == record[k] == addition[k] for k in ("address", "scope"))
            and accounts_for(addition["tags"], result.get("added_tags"), present)
            and (not result["created"] or not present)
            and set(map(str.casefold, addition["tags"])) <= set(map(str.casefold, record["tags"])))


def capacity_items(body, additions):
    """Retry only when the server accounts for every tag on each full record."""
    if not isinstance(body, dict) or body.get("code") != "tag_limit":
        return None
    entries = body.get("at_capacity")
    if not isinstance(entries, list) or not entries:
        return None
    asked = {(item["address"], item["scope"]): item["tags"] for item in additions}
    full = {}
    for item in entries:
        if not isinstance(item, dict):
            return None
        address, scope = item.get("address"), item.get("scope")
        if not isinstance(address, str) or not isinstance(scope, str):
            return None
        key = address, scope
        missing, present = item.get("not_added_tags"), item.get("already_present_tags")
        if key not in asked or key in full or not missing or not accounts_for(asked[key], missing, present):
            return None
        full[key] = {"address": address, "scope": scope, "tags": missing,
                     "already_present_tags": present, "reason": "tag_limit"}
    return full


def scope_options(parser):
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--chain", metavar="ID", help="edit one network")
    group.add_argument("--global", dest="everywhere", action="store_true", help="edit all networks (default)")


def chosen_scope(parser, chain):
    if chain is None:
        return "global"
    if not CHAIN.fullmatch(chain):
        parser.error(f"not a chain id: {chain!r}")
    return f"eip155:{chain}"


def write_input(argv: list[str], command: str, description: str) -> tuple[argparse.Namespace, list[dict]]:
    parser = CliParser(
        prog=f"{PROG} {command}",
        description=description,
        epilog="Writes read the book's token from its configured file; it is never an argument.")
    parser.add_argument("name", nargs="*", metavar="ADDRESS=TAG",
                        help="one or more addresses and the name each one has")
    scope_options(parser)
    parser.add_argument("--file", metavar="PATH",
                        help="read `ADDRESS Tag` lines from a file, or - for stdin")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)

    scope = chosen_scope(parser, args.chain)
    if not args.name and not args.file:
        parser.print_help()
        return args, []

    names = additions_from(chain(args.name, read_lines(args.file)), scope)
    return args, names


def add(argv: list[str]) -> int:
    args, additions = write_input(argv, "add", "Add names, preserving existing primary names.")
    if not additions:
        return 0

    try:
        book, token = connection()
    except Unconfigured as reason:
        sys.exit(f"{PROG}: {reason}")

    pending = additions
    not_added = []
    results = []
    problem = None
    try:
        status, body = request(book + "/tags", method="POST", token=token,
                               body={"additions": pending})
        if status == 409:
            full = capacity_items(body, pending)
            if full is None:
                problem = "the book refused the batch without a usable capacity report; nothing was written"
            else:
                not_added = list(full.values())
                pending = [item for item in pending
                           if (item["address"], item["scope"]) not in full]
                if pending:
                    # The first request wrote nothing. Try unaffected items
                    # once, then stop, whatever the second reply says.
                    status, body = request(book + "/tags", method="POST", token=token,
                                           body={"additions": pending})
                else:
                    status, body = 200, {"results": []}
    except Unavailable as reason:
        # A lost reply may have landed. A blind retry could restore a tag
        # someone removed between the two requests.
        status = None  # A retry may have lost its reply after the original capacity refusal.
        problem = f"book unavailable: {reason}. Whether anything was added is unknown"

    if problem is None:
        if status == 401:
            problem = "the book did not accept the token"
        elif status != 200:
            detail = body.get("detail") if isinstance(body, dict) else None
            problem = f"the book answered {status}: {detail or 'refused'}"
        else:
            answer = body.get("results") if isinstance(body, dict) else None
            if (not isinstance(answer, list) or len(answer) != len(pending)
                    or not all(confirmed(result, item)
                               for result, item in zip(answer, pending, strict=True))):
                problem = "the book did not confirm every tag; whether the write landed is unknown"
            else:
                results = answer

    if args.json:
        print(json.dumps({"results": results, "not_added": not_added,
                          **({"error": problem, "unconfirmed": write_unconfirmed(status)} if problem else {})}, indent=2))
    else:
        for result in results:
            if result["added_tags"]:
                action = "created" if result["created"] else "added"
                print(f"{short(result['address'])}  {' · '.join(result['added_tags'])}  {action}")
            if result["already_present_tags"]:
                print(f"{short(result['address'])}  "
                      f"{' · '.join(result['already_present_tags'])}  already present")
        for item in not_added:
            if item["already_present_tags"]:
                print(f"{short(item['address'])}  "
                      f"{' · '.join(item['already_present_tags'])}  already present")
            print(f"{short(item['address'])}  {' · '.join(item['tags'])}  not added (tag limit)")
    if problem:
        print(f"{PROG}: {problem}", file=sys.stderr)
        return 2
    return 3 if not_added else 0


def rename(argv: list[str]) -> int:
    args, names = write_input(argv, "rename", "Replace existing primary names, preserving other aliases.")
    if not names:
        return 0
    if any(len(item["tags"]) != 1 for item in names):
        sys.exit(f"{PROG}: rename takes one name per address")
    return edit_existing(names, args.json)


def describe(argv: list[str]) -> int:
    parser = CliParser(prog=f"{PROG} describe", description="Set useful context on an existing address record.")
    parser.add_argument("address", help="one full Ethereum address")
    parser.add_argument("text", help='plain text, at most 1024 characters; "" clears the description')
    scope_options(parser)
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)
    address = normalize([args.address])[0]
    scope = chosen_scope(parser, args.chain)
    try:
        text = clean_description(args.text)
    except ValueError as reason:
        parser.error(str(reason))
    return edit_existing([{"address": address, "scope": scope}], args.json, description=text)


def edit_existing(items, as_json, *, description=None):
    """Read one snapshot, update exact scopes, and verify every saved record."""
    renaming = description is None
    unconfirmed = False
    try:
        book, token = connection()
        records = records_of(book, token)
        changes = []
        for item in items:
            address, scope = item["address"], item["scope"]
            current = records.get(address, {}).get(scope)
            if current is None:
                sys.exit(f"{PROG}: {address} is not named on {scope_name(scope)}. Please use add for a new record")
            change = {"address": address, "scope": scope, "version": current["version"], "tags": current["tags"]}
            if renaming:
                name = item["tags"][0]
                change["tags"] = [name, *(tag for tag in current["tags"][1:] if tag.casefold() != name.casefold())]
                if change["tags"] == current["tags"]:
                    continue
            else:
                if current.get("description", "") == description:
                    continue
                change["description"] = description
            changes.append(change)
        if changes:
            unconfirmed = True
            status, body = request(book + "/tags", method="PUT", token=token, body={"changes": changes})
            if status != 200:
                unconfirmed = write_unconfirmed(status)
                if status == 409:
                    result = "nothing was renamed" if renaming else "the description was not saved"
                    raise Unavailable(f"saved elsewhere, {result}. Review the current record first")
                raise Unavailable(f"the book answered {status}")
            saved = body.get("records") if isinstance(body, dict) else None
            if not isinstance(saved, list) or len(saved) != len(changes):
                raise Unavailable("the book did not confirm every change")
            for row, change in zip(saved, changes, strict=True):
                scopes = records[change["address"]]
                previous = scopes[change["scope"]]
                if (not readable(row) or any(row[k] != change[k] for k in ("address", "scope", "tags"))
                        or row["version"] == change["version"] or row.get("source") != previous.get("source")
                        or row.get("description", "") != change.get("description", previous.get("description", ""))):
                    raise Unavailable("the book confirmed a different record")
                scopes[change["scope"]] = row
    except Unconfigured as reason:
        sys.exit(f"{PROG}: {reason}")
    except Unavailable as reason:
        problem = str(reason)
        if unconfirmed:
            problem += ". The outcome is unknown. Check the book before retrying"
        if as_json:
            print(json.dumps({"results": [], "error": problem, "unconfirmed": unconfirmed}, indent=2))
        print(f"{PROG}: {problem}", file=sys.stderr)
        return 2

    if renaming or as_json:
        report([entry(records[item["address"]][item["scope"]]) for item in items], book, as_json)
    else:
        print(f"{short(address)}  {scope_name(scope)}  Description {'saved' if description else 'cleared'}")
    return 0


# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------

USAGE = f"""usage: {PROG} <command> [options]

  serve    run a private book on this machine
  keys     create, list or revoke named keys on the server
  backup   save a complete SQLite snapshot on the server
  restore  load a snapshot into a fresh data directory

  connect  set up this CLI with a private server link
  lookup   what your book calls an Ethereum address
  add      record a name your work established
  rename   correct an existing primary name
  describe set or clear useful context on an existing record

`{PROG} <command> --help` describes one command.
"""


def main() -> int:
    argv = sys.argv[1:]
    if not argv or argv[0] in {"-h", "--help"}:
        print(USAGE, end="")
        return 0
    name, rest = argv[0], argv[1:]
    commands = {"keys": manage_keys, "connect": connect, "lookup": lookup,
                "add": add, "rename": rename, "describe": describe}
    try:
        if name in commands:
            return commands[name](rest)
        if name in {"backup", "restore"}:
            from .backup import main as snapshot
            return snapshot(name, rest)
        if name == "serve":
            from .server import main as run_server
            run_server(rest)
            return 0
    except (InvalidBook, sqlite3.Error, OSError) as error:
        sys.exit(f"{PROG}: {error}")
    sys.exit(f"{PROG}: no such command: {name!r}. Try '{PROG} --help'.")


if __name__ == "__main__":
    sys.exit(main())
