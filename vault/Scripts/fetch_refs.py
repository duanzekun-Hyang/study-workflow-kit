#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
学习工作流套件 · 本地 0-Token 三引擎参考资料抓取与质量体检脚本（v3.12.0）

架构定位：
  阶段 1（AI 探路寻源）产出 <项目>/资料/参考/清单.json
  阶段 2（本脚本 · 0 Token）按源择优抓回干净的一手 Markdown：
    - 引擎 1：Git sparse-checkout / Raw .md 零损直取（绝不往 Obsidian 库写入 .git）
    - 引擎 2：BS4 主正文容器裁剪 + 本机 Pandoc 转 GFM（保真代码块、表格、Man 手册定义列表）
    - 引擎 3：Trafilatura 散文去噪提取（社科/专栏/非标网页及无 Pandoc 兜底）
    - 大体积 PDF：资料/原书 软链接 + 资料/参考/ref-*.md file:/// 直达索引页
  同步执行 4 项客观质量体检，并生成 <项目>/资料/参考/目录.md。
"""

import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

try:
    from bs4 import BeautifulSoup
except ImportError:
    BeautifulSoup = None

try:
    import trafilatura
except ImportError:
    trafilatura = None

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# 常见二手聚合博客 / 无审校投稿站 / SEO 内容农场域名（用于自动亮黄牌预警）
AGGREGATOR_DOMAINS = {
    "csdn.net", "blog.csdn.net", "cnblogs.com", "juejin.cn", "zhihu.com",
    "zhuanlan.zhihu.com", "51cto.com", "blog.51cto.com", "jianshu.com",
    "segmentfault.com", "oschina.net", "my.oschina.net",
    "medium.com", "dev.to", "oneuptime.com", "geeksforgeeks.org",
    "w3schools.com", "tutorialspoint.com", "javatpoint.com", "hackernoon.com",
    "baeldung.com", "makeuseof.com", "howtogeek.com", "tecmint.com",
    "phoenixnap.com", "linuxize.com", "cyberciti.biz", "fosslinux.com",
    "itsfoss.com", "substack.com",
}

# 典型一手官方/标准/学术/核心文档域关键词
OFFICIAL_EXACT_OR_SUFFIX = (
    ".edu", ".edu.cn", ".gov", ".ac.uk", ".ac.jp",
    "ubuntu.com", "canonical.com", "debian.org", "redhat.com", "fedoraproject.org",
    "openbsd.org", "openssh.com", "kernel.org", "systemd.io", "freedesktop.org",
    "nginx.org", "nginx.com", "docker.com", "mozilla.org", "ietf.org", "w3.org",
    "lpi.org", "dev-sec.io", "cisecurity.org", "owasp.org", "cloudflare.com",
    "linuxcommand.org", "missing-semester-cn.github.io", "missing.csail.mit.edu",
    "python.org", "nodejs.org", "rust-lang.org", "go.dev", "kubernetes.io",
    "postgresql.org", "mysql.com", "mariadb.com", "sqlite.org", "git-scm.com",
    "gnu.org", "man7.org", "freebsd.org", "netfilter.org", "openssl.org",
)

COMMUNITY_TRUSTED_SUFFIX = (
    "wiki.archlinux.org", "digitalocean.com", "jvns.ca", "wizardzines.com",
    "readthedocs.io", "readthedocs.org", "github.io",
)


def configure_stdio():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def safe_id(raw: str) -> str:
    s = re.sub(r"[^A-Za-z0-9._-]+", "-", str(raw or "").strip())
    s = re.sub(r"-{2,}", "-", s).strip("-.")
    return s[:64] or "untitled"


def find_pandoc() -> str | None:
    p = shutil.which("pandoc")
    if p:
        return p
    local_app = os.environ.get("LOCALAPPDATA", "")
    if local_app:
        cand = Path(local_app) / "Pandoc" / "pandoc.exe"
        if cand.is_file():
            return str(cand)
    prog = os.environ.get("ProgramFiles", "")
    if prog:
        cand = Path(prog) / "Pandoc" / "pandoc.exe"
        if cand.is_file():
            return str(cand)
    return None


def find_git() -> str | None:
    return shutil.which("git")


def normalize_domain(url: str) -> str:
    if not url:
        return ""
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def classify_source_tier(url: str, kind: str) -> tuple[str, list[str]]:
    """根据最终真实落地域名判定信源等级，返回 (tier_label, warnings)。"""
    warns: list[str] = []
    if kind == "pdf_link":
        return "📄 本地/网盘原件", warns
    host = normalize_domain(url)
    if not host:
        return "📘 参考资料", warns

    for agg in AGGREGATOR_DOMAINS:
        if host == agg or host.endswith("." + agg):
            warns.append(f"二手聚合站预警（{host}）")
            return "⚠️ 二手聚合/博客", warns

    if host in ("github.com", "raw.githubusercontent.com"):
        return "🏛️ 一手 Git 源码/文档", warns

    if host.startswith(("docs.", "man.", "manpages.", "developer.", "infosec.", "learning.", "releases.")):
        return "🏛️ 一手官方/标准源", warns

    for suf in OFFICIAL_EXACT_OR_SUFFIX:
        if suf.startswith("."):
            if host.endswith(suf):
                return "🏛️ 一手官方/学术源", warns
        elif host == suf or host.endswith("." + suf):
            return "🏛️ 一手官方/标准源", warns

    for suf in COMMUNITY_TRUSTED_SUFFIX:
        if host == suf or host.endswith("." + suf):
            return "📘 高口碑文档/社区", warns

    return "📘 外部参考源", warns


# ---------- Obsidian 表格管道符安全转义（与 lib_ai.js fixTablePipes 同规则） ----------
DELIM_RE = re.compile(r"^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$")


def _html_code(s: str) -> str:
    specials = set("&<>|\\*_`[]$~=#^%!")
    return "<code>" + "".join(f"&#{ord(c)};" if c in specials else c for c in s) + "</code>"


def _escape_row_pipes(row: str) -> str:
    out: list[str] = []
    i = 0
    n = len(row)
    while i < n:
        ch = row[i]
        if ch == "\\":
            out.append(row[i : i + 2])
            i += 2
            continue
        if ch == "`":
            k = i
            while k < n and row[k] == "`":
                k += 1
            fence = row[i:k]
            # 找配对的反引号围栏
            m = re.search(r"(^|[^`])" + re.escape(fence) + r"(?!`)", row[k:])
            if not m:
                out.append(fence)
                i = k
                continue
            end = k + m.start() + len(m.group(1))
            code = row[k:end]
            if re.search(r"(^|[^\\])\|", code):
                if len(code) >= 2 and code.startswith(" ") and code.endswith(" ") and code.strip():
                    code = code[1:-1]
                out.append(_html_code(code))
            else:
                out.append(fence + code + fence)
            i = end + len(fence)
            continue
        if ch == "[" and i + 1 < n and row[i + 1] == "[":
            end = row.find("]]", i + 2)
            if end > 0:
                inner = re.sub(r"\\?\|", r"\\|", row[i + 2 : end])
                out.append("[[" + inner + "]]")
                i = end + 2
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def fix_table_pipes(text: str) -> str:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    in_table = [False] * len(lines)
    fence = None

    def bare(line: str) -> str:
        return re.sub(r"^(\s*>)*\s*", "", line)

    for i, line in enumerate(lines):
        b = bare(line)
        fm = re.match(r"^(`{3,}|~{3,})", b)
        if fence:
            if fm and fm.group(1)[0] == fence[0] and len(fm.group(1)) >= len(fence) and not b[len(fm.group(1)):].strip():
                fence = None
            continue
        if fm:
            fence = fm.group(1)
            continue
        if "|" in b and "-" in b and DELIM_RE.match(b) and i > 0 and "|" in bare(lines[i - 1]):
            in_table[i - 1] = True
            for j in range(i + 1, len(lines)):
                bj = bare(lines[j])
                if not bj.strip() or "|" not in bj or re.match(r"^(`{3,}|~{3,})", bj):
                    break
                in_table[j] = True

    for i, line in enumerate(lines):
        if in_table[i] and "|" in line:
            lines[i] = _escape_row_pipes(line)
    return "\n".join(lines)


def strip_frontmatter(md: str) -> str:
    s = md.lstrip("\ufeff")
    if s.startswith("---\n") or s.startswith("---\r\n"):
        m = re.match(r"^---\r?\n[\s\S]*?\r?\n---\r?\n*", s)
        if m:
            return s[m.end():].lstrip()
    return s


def sanitize_markdown(md: str) -> str:
    text = md.replace("\r\n", "\n").replace("\r", "\n")
    # 清理行尾多余空白，收拢连续空行
    lines = [ln.rstrip() for ln in text.split("\n")]
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    # 检查围栏代码块是否成对闭合
    fence_open = False
    fence_marker = "```"
    for ln in text.split("\n"):
        m = re.match(r"^\s*(`{3,}|~{3,})", ln)
        if m:
            mk = m.group(1)
            if not fence_open:
                fence_open = True
                fence_marker = mk[0] * len(mk)
            elif mk[0] == fence_marker[0] and len(mk) >= len(fence_marker) and not ln.strip()[len(mk):].strip():
                fence_open = False
    if fence_open:
        text += f"\n{fence_marker}"
    text = fix_table_pipes(text)
    return text + "\n"


def count_code_blocks(md: str) -> int:
    in_fence = False
    fence_ch = ""
    fence_len = 0
    count = 0
    for ln in md.split("\n"):
        m = re.match(r"^\s*(`{3,}|~{3,})", ln)
        if m:
            mk = m.group(1)
            if not in_fence:
                in_fence = True
                fence_ch = mk[0]
                fence_len = len(mk)
                count += 1
            elif mk[0] == fence_ch and len(mk) >= fence_len and not ln.strip()[len(mk):].strip():
                in_fence = False
    return count


def count_tables(md: str) -> int:
    count = 0
    in_tbl = False
    for ln in md.split("\n"):
        if "|" in ln and DELIM_RE.match(ln.strip()):
            if not in_tbl:
                count += 1
                in_tbl = True
        elif not ln.strip():
            in_tbl = False
    return count


def http_get(url: str, timeout: int = 25) -> tuple[bytes, str, str]:
    """发起 HTTP GET，自动跟随重定向，返回 (content_bytes, final_url, content_type)。"""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
        final_url = resp.geturl() or url
        ctype = resp.headers.get("Content-Type", "")
        return data, final_url, ctype


def decode_bytes(data: bytes, content_type: str = "") -> str:
    m = re.search(r"charset=([A-Za-z0-9_-]+)", content_type, re.I)
    encs = [m.group(1)] if m else []
    encs.extend(["utf-8", "utf-8-sig", "gb18030", "latin-1"])
    for enc in encs:
        try:
            return data.decode(enc)
        except Exception:
            continue
    return data.decode("utf-8", errors="replace")


def extract_with_bs4_pandoc(html: str, pandoc_path: str) -> tuple[str, int]:
    """引擎 2：BS4 锁定主正文容器 + 规范化 <pre> 代码块 + Pandoc 转 GFM。返回 (md, raw_pre_count)。"""
    soup = BeautifulSoup(html, "lxml" if "lxml" in sys.modules else "html.parser")

    # 定位主正文容器（优先语义标签与常见文档站主容器）
    container = None
    selectors = [
        "main",
        "article",
        "[role='main']",
        "div.manual-text",          # man.openbsd.org
        "div.mw-parser-output",     # ArchWiki / MediaWiki
        "div.markdown-body",        # GitHub / Docs
        "#main-content",
        "#content",
        "div.document",             # Sphinx / ReadTheDocs
        "div.wy-nav-content",
        "div.body",
    ]
    for sel in selectors:
        found = soup.select_one(sel)
        if found and len(found.get_text(" ", strip=True)) >= 200:
            container = found
            break
    if container is None:
        container = soup.body or soup

    # 剔除页面噪音元素
    noise_selectors = [
        "script", "style", "noscript", "svg", "iframe", "form", "button",
        "nav", "header", "footer", "aside",
        "[role='navigation']", "[role='banner']", "[role='contentinfo']",
        "[aria-hidden='true']",
        ".sidebar", ".toc", "#toc", ".table-of-contents", ".breadcrumb", ".breadcrumbs",
        ".edit-page", ".headerlink", ".copy-button", ".copy-code",
        ".lineno", ".linenos", "td.linenos", ".highlight-lineno",
        "table.head", "table.foot",  # man.openbsd.org 页眉页脚
    ]
    for sel in noise_selectors:
        for el in container.select(sel):
            el.decompose()

    # 合并相邻的 <code> 标签（如 Ubuntu 文档把单条命令按词拆成多个相邻 <code>）
    for code in list(container.find_all("code")):
        if code.parent is None or code.find_parent("pre") is not None:
            continue
        while code.next_sibling is not None and getattr(code.next_sibling, "name", None) == "code":
            nxt = code.next_sibling
            code.string = code.get_text() + nxt.get_text()
            nxt.decompose()

    # 规范化 <pre> 代码块，防止 Prism/Pygments 嵌套 <span> 导致 Pandoc 输出脏 HTML 或丢换行
    pres = container.find_all("pre")
    raw_pre_count = len(pres)
    for pre in pres:
        lang = ""
        code_el = pre.find("code")
        for node in (code_el, pre):
            if node and node.get("class"):
                for cls in node.get("class"):
                    mm = re.match(r"^(?:language-|lang-|highlight-)([A-Za-z0-9_+-]+)$", str(cls))
                    if mm:
                        lang = mm.group(1)
                        break
            if lang:
                break
        # 补齐换行：<br> 转 \n
        for br in pre.find_all("br"):
            br.replace_with("\n")
        raw_code = pre.get_text()
        pre.clear()
        new_code = soup.new_tag("code")
        # 始终带 language-* 类，确保 Pandoc GFM 输出标准 ``` 围栏代码块而非 4 空格缩进
        new_code["class"] = [f"language-{lang or 'text'}"]
        new_code.string = raw_code
        pre.append(new_code)

    clean_html = str(container)
    proc = subprocess.run(
        [pandoc_path, "-f", "html", "-t", "gfm-raw_html", "--wrap=none"],
        input=clean_html.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=45,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode("utf-8", errors="replace").strip()[:300] or "pandoc 转换失败")
    md = proc.stdout.decode("utf-8", errors="replace")
    # 清理 Pandoc 在某些简单链接/锚点留下的空链接或多余转义
    md = re.sub(r"^\[\]\(#[^)]*\)\s*", "", md, flags=re.M)
    return md, raw_pre_count


def extract_with_trafilatura(html: str, final_url: str) -> str:
    """引擎 3：Trafilatura 正文去噪提取。"""
    if trafilatura is None:
        raise RuntimeError("未安装 trafilatura")
    res = trafilatura.extract(
        html,
        url=final_url,
        output_format="markdown",
        include_tables=True,
        include_links=True,
        include_formatting=True,
        favor_recall=True,
    )
    return res or ""


def fetch_web_item(item: dict, pandoc_path: str | None) -> dict:
    url = str(item.get("url") or "").strip()
    if not url:
        raise ValueError("缺少 url 字段")

    raw_bytes, final_url, ctype = http_get(url)
    text = decode_bytes(raw_bytes, ctype)

    # 直链 .md / .txt 直接走原生文本通道
    if (
        item.get("kind") == "raw"
        or re.search(r"\.(md|markdown|txt)(\?|$)", final_url, re.I)
        or "text/markdown" in ctype.lower()
        or "text/plain" in ctype.lower()
    ):
        md = sanitize_markdown(strip_frontmatter(text))
        return {
            "markdown": md,
            "final_url": final_url,
            "engine": "raw-markdown",
            "raw_pre_count": 0,
        }

    # HTML 页面：先统计结构特征
    has_tech_struct = bool(re.search(r"<(pre|table|dl)\b", text, re.I))
    force_engine = str(item.get("engine") or "").lower().strip()
    raw_pre_count = len(re.findall(r"<pre\b", text, re.I))

    md_pandoc = ""
    md_traf = ""
    used_engine = ""

    if force_engine == "trafilatura" and trafilatura is not None:
        md_traf = extract_with_trafilatura(text, final_url)
        used_engine = "trafilatura"
    elif (has_tech_struct or force_engine == "pandoc") and pandoc_path and BeautifulSoup is not None:
        try:
            md_pandoc, raw_pre_count = extract_with_bs4_pandoc(text, pandoc_path)
            used_engine = "bs4+pandoc"
        except Exception:
            md_pandoc = ""
        # 如果 Pandoc 提取结果异常过短，回退 Trafilatura 择优
        if len(md_pandoc.strip()) < 350 and trafilatura is not None:
            try:
                md_traf = extract_with_trafilatura(text, final_url)
                if len(md_traf.strip()) > len(md_pandoc.strip()):
                    used_engine = "trafilatura(fallback)"
            except Exception:
                pass
    elif trafilatura is not None:
        md_traf = extract_with_trafilatura(text, final_url)
        used_engine = "trafilatura"
        if len(md_traf.strip()) < 350 and pandoc_path and BeautifulSoup is not None:
            try:
                md_pandoc, raw_pre_count = extract_with_bs4_pandoc(text, pandoc_path)
                if len(md_pandoc.strip()) > len(md_traf.strip()):
                    used_engine = "bs4+pandoc(fallback)"
            except Exception:
                pass
    elif pandoc_path and BeautifulSoup is not None:
        md_pandoc, raw_pre_count = extract_with_bs4_pandoc(text, pandoc_path)
        used_engine = "bs4+pandoc"
    else:
        # 极端兜底：去标签纯文本
        plain = re.sub(r"<(script|style)[^>]*>[\s\S]*?</\1>", "", text, flags=re.I)
        plain = re.sub(r"<[^>]+>", "\n", plain)
        md_traf = plain
        used_engine = "stdlib-fallback"

    chosen = md_pandoc if used_engine.startswith("bs4+pandoc") else md_traf
    return {
        "markdown": sanitize_markdown(chosen),
        "final_url": final_url,
        "engine": used_engine,
        "raw_pre_count": raw_pre_count,
    }


def fetch_git_item(item: dict, git_path: str | None, pandoc_path: str | None) -> dict:
    if not git_path:
        raise RuntimeError("系统未找到 git 命令")
    repo = str(item.get("repo") or "").strip()
    rel_path = str(item.get("path") or "").strip().lstrip("/")
    branch = str(item.get("branch") or "").strip()
    if not repo or not rel_path:
        raise ValueError("kind=git 必须提供 repo 和 path")

    cache_root = Path(tempfile.gettempdir()) / "study-workflow-git-cache"
    cache_root.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(f"{repo}|{branch}".encode("utf-8")).hexdigest()[:12]
    repo_dir = cache_root / key

    def run_git(args: list[str], cwd: Path | None = None):
        env = os.environ.copy()
        env["GIT_TERMINAL_PROMPT"] = "0"
        proc = subprocess.run(
            [git_path, *args],
            cwd=str(cwd) if cwd else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=90,
            env=env,
            check=False,
        )
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"git {' '.join(args[:2])} 失败：{err[:300]}")
        return proc.stdout.decode("utf-8", errors="replace")

    if not (repo_dir / ".git").exists():
        if repo_dir.exists():
            shutil.rmtree(repo_dir, ignore_errors=True)
        clone_args = ["clone", "--depth", "1", "--filter=blob:none", "--no-checkout"]
        if branch:
            clone_args.extend(["--branch", branch])
        clone_args.extend([repo, str(repo_dir)])
        run_git(clone_args)
        run_git(["sparse-checkout", "init", "--no-cone"], cwd=repo_dir)

    # 追加或设置稀疏检出路径（保留已检出的同仓库其他路径）
    run_git(["sparse-checkout", "add", rel_path], cwd=repo_dir)
    run_git(["checkout"], cwd=repo_dir)

    target = repo_dir / Path(rel_path)
    if not target.exists():
        raise FileNotFoundError(f"仓库中找不到路径：{rel_path}")

    chunks: list[str] = []
    if target.is_file():
        files = [target]
    else:
        files = sorted(
            p for p in target.rglob("*")
            if p.is_file() and p.suffix.lower() in (".md", ".markdown", ".rst", ".txt")
        )
        if not files:
            raise FileNotFoundError(f"目录下未找到 Markdown/RST/TXT 文件：{rel_path}")

    for fp in files:
        content = fp.read_text(encoding="utf-8", errors="replace")
        if fp.suffix.lower() == ".rst" and pandoc_path:
            proc = subprocess.run(
                [pandoc_path, "-f", "rst", "-t", "gfm-raw_html", "--wrap=none"],
                input=content.encode("utf-8"),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=30,
                check=False,
            )
            if proc.returncode == 0:
                content = proc.stdout.decode("utf-8", errors="replace")
        else:
            content = strip_frontmatter(content)
        if len(files) > 1:
            chunks.append(f"## 来源文件：`{fp.relative_to(repo_dir).as_posix()}`\n\n{content.strip()}")
        else:
            chunks.append(content.strip())

    source_url = str(item.get("source_url") or item.get("url") or "").strip()
    if not source_url and "github.com" in repo:
        base = re.sub(r"\.git$", "", repo).rstrip("/")
        br = branch or "HEAD"
        source_url = f"{base}/blob/{br}/{rel_path}"

    return {
        "markdown": sanitize_markdown("\n\n---\n\n".join(chunks)),
        "final_url": source_url or repo,
        "engine": "git-sparse",
        "raw_pre_count": 0,
    }


def fetch_pdf_link_item(item: dict, project_dir: Path) -> dict:
    local_path_raw = str(item.get("local_path") or "").strip()
    source_url = str(item.get("url") or item.get("source_url") or "").strip()
    title = str(item.get("title") or item.get("id") or "本地原件").strip()
    why = str(item.get("why") or "").strip()

    lines = [f"# {title}", ""]
    link_status = "未提供本地路径"
    size_str = "未知"
    if local_path_raw:
        src = Path(local_path_raw)
        file_uri = "file:///" + src.as_posix().lstrip("/")
        if src.exists():
            sz = src.stat().st_size
            size_str = f"{sz / (1024 * 1024):.1f} MB" if sz >= 1024 * 1024 else f"{sz / 1024:.1f} KB"
            raw_dir = project_dir / "资料" / "原书"
            raw_dir.mkdir(parents=True, exist_ok=True)
            dst_link = raw_dir / src.name
            if dst_link.exists() or dst_link.is_symlink():
                link_status = f"已存在于 `资料/原书/{src.name}`"
            else:
                try:
                    os.symlink(str(src), str(dst_link))
                    link_status = f"已在 `资料/原书/{src.name}` 建立软链接（不进 Git）"
                except OSError:
                    link_status = "Windows 非管理员模式未建系统软链接，已生成下方一键直达链接"
            lines.append(f"- **一键打开原件**：[{src.name}]({file_uri})（{size_str}）")
        else:
            link_status = f"本地路径当前不存在：`{local_path_raw}`（请确认网盘是否已同步）"
            lines.append(f"- **预期本地路径**：`{local_path_raw}`（当前未找到，同步后即可打开）")
    if source_url:
        lines.append(f"- **原始下载/介绍页**：{source_url}")
    lines.append(f"- **链接状态**：{link_status}")
    if why:
        lines.extend(["", "## 参考重点", "", why])
    return {
        "markdown": sanitize_markdown("\n".join(lines)),
        "final_url": source_url or local_path_raw,
        "engine": "pdf-link",
        "raw_pre_count": 0,
    }


def yaml_escape(s: str) -> str:
    return json.dumps(str(s), ensure_ascii=False)


def format_lessons(lessons) -> list[str]:
    out = []
    for x in lessons or []:
        t = str(x).strip()
        if t.isdigit():
            t = t.zfill(2)
        if t and t not in out:
            out.append(t)
    return out


def track_zh(track: str) -> str:
    t = str(track or "").lower().strip()
    if t in ("fact", "official", "事实源", "事实", "轨a", "a"):
        return "事实源"
    return "教学源"


def write_ref_file(
    ref_path: Path,
    project_rel: str,
    item: dict,
    body_md: str,
    final_url: str,
    engine: str,
    tier_label: str,
    warnings: list[str],
    today: str,
):
    rid = safe_id(item.get("id") or item.get("title"))
    title = str(item.get("title") or rid).strip()
    tzh = track_zh(item.get("track"))
    track_badge = "轨 A · 事实裁决源（定参数与版本准确度）" if tzh == "事实源" else "轨 B · 教学与实践源（定直觉类比、因果与防坑）"
    lessons = format_lessons(item.get("lessons"))
    module = str(item.get("module") or "").strip()
    why = str(item.get("why") or "").strip()
    dir_link = f"[[{project_rel}/资料/参考/目录|← 返回参考资料目录]]" if project_rel else "[[资料/参考/目录|← 返回参考资料目录]]"

    fm = [
        "---",
        "type: 参考资料",
        f"ref_id: {yaml_escape(rid)}",
        f"track: {tzh}",
        f"module: {yaml_escape(module)}",
        f"lessons: {json.dumps(lessons, ensure_ascii=False)}",
        f"source_url: {yaml_escape(final_url)}",
        f"engine: {yaml_escape(engine)}",
        f"source_tier: {yaml_escape(tier_label)}",
        f"fetched: {today}",
        "---",
    ]
    callout = [
        dir_link,
        "",
        f"> [!info] 一手参考原文（{track_badge}）",
        f"> - **标题**：{title}",
        f"> - **真实来源**：{final_url or '（本地原件）'}",
        f"> - **信源评级**：{tier_label} · **提取引擎**：`{engine}` · **抓取日期**：{today}",
        f"> - **绑定课程**：{'、'.join(lessons) if lessons else '通用'}",
    ]
    if why:
        callout.append(f"> - **参考用途**：{why}")
    if warnings:
        callout.append(f"> - **⚠️ 质量体检提醒**：{'；'.join(warnings)}")
    callout.append("> - **裁决纪律**：若本文与本项目的 `准备.md` 环境实测或验收约束冲突，一律以环境实测与项目约束为准。")

    content = "\n".join(fm) + "\n" + "\n".join(callout) + "\n\n" + body_md
    ref_path.parent.mkdir(parents=True, exist_ok=True)
    ref_path.write_text(content, encoding="utf-8", newline="\n")


def inspect_existing_ref(ref_path: Path) -> dict:
    """从已缓存的 ref-*.md 读取基本体征（跳过重抓时仍可生成完整目录体检表）。"""
    text = ref_path.read_text(encoding="utf-8", errors="replace")
    body = strip_frontmatter(text)
    # 去掉顶部 callout
    body_clean = re.sub(r"^\[\[[^\]]+\]\]\s*\n+(?:>[^\n]*\n)+\s*", "", body)
    fm_url = (re.search(r'^source_url:\s*"?(.*?)"?\s*$', text, re.M) or [None, ""])[1]
    fm_engine = (re.search(r'^engine:\s*"?(.*?)"?\s*$', text, re.M) or [None, "cached"])[1]
    return {
        "final_url": fm_url,
        "engine": fm_engine,
        "chars": len(body_clean.strip()),
        "lines": len(text.splitlines()),
        "size_kb": round(ref_path.stat().st_size / 1024, 1),
        "code_blocks": count_code_blocks(body_clean),
        "tables": count_tables(body_clean),
    }


def build_index_md(
    project_rel: str,
    records: list[dict],
    today: str,
) -> str:
    ok_n = sum(1 for r in records if r["status"] in ("ok", "skipped") and not r["warnings"])
    warn_n = sum(1 for r in records if r["status"] in ("ok", "skipped") and r["warnings"])
    fail_n = sum(1 for r in records if r["status"] == "failed")

    def ref_wikilink(rid: str) -> str:
        p = f"{project_rel}/资料/参考/ref-{rid}" if project_rel else f"资料/参考/ref-{rid}"
        return f"[[{p}]]"

    lines = [
        "# 离线双轨参考资料目录",
        "",
        f"> 最后更新：{today} · 共登记 **{len(records)}** 篇：✅ 正常权威 **{ok_n}** 篇 · ⚠️ 黄牌提醒 **{warn_n}** 篇 · ❌ 失败 **{fail_n}** 篇",
        "> - **自己单看**：直接点击下方双链在 Obsidian 离线阅读干净的一手原文，每篇顶部都有原网页溯源链接。",
        "> - **AI 开课**：`lib_study.js` 会按 `清单.json` 自动把本课绑定的本地原文路径喂给 AI（含 DeepSeek / DSH / AGY），零盲搜直读：**轨 A 事实源定参数准确度 + 轨 B 教学源定讲法与防坑**。",
        "> - **大体积 PDF**：放网盘或本地硬盘，在 `清单.json` 里用 `kind: \"pdf_link\"` 登记，不占 Git 体积。",
        "",
        "## 一、寻源质量体检摘要（30 秒判断搜索质量）",
        "",
    ]

    if fail_n == 0 and warn_n == 0 and ok_n > 0:
        lines.append("> [!success] 本次体检全部通过：无死链、无二手 SEO 聚合站预警、无动态空壳页。")
    else:
        lines.append("> [!warning] 体检发现需要关注的条目（请核对下方台账里的 ⚠️ / ❌ 项，必要时在 `清单.json` 替换链接后重跑 0-Token 抓取）：")
        for r in records:
            if r["status"] == "failed":
                lines.append(f"> - ❌ `{r['id']}`（{r['title']}）：{r['error']}")
            elif r["warnings"]:
                lines.append(f"> - ⚠️ `{r['id']}`（{r['title']}）：{'；'.join(r['warnings'])}")

    # 二、按课双轨绑定速查表
    by_lesson: dict[str, dict[str, list[dict]]] = {}
    for r in records:
        if r["status"] == "failed":
            continue
        tkey = "fact" if r["track"] == "事实源" else "pedagogy"
        for lno in (r["lessons"] or ["通用"]):
            by_lesson.setdefault(lno, {"fact": [], "pedagogy": []})[tkey].append(r)

    lines.extend([
        "",
        "## 二、按课双轨绑定速查表",
        "",
        "| 课号 | 轨 A · 事实裁决源（定参数准确度） | 轨 B · 教学与实践源（定讲法与防坑） | 覆盖体检 |",
        "|---|---|---|---|",
    ])
    for lno in sorted(by_lesson.keys()):
        facts = by_lesson[lno]["fact"]
        peds = by_lesson[lno]["pedagogy"]

        def fmt_cell(arr: list[dict]) -> str:
            if not arr:
                return "—"
            parts = []
            for x in arr:
                sz = f"{x['size_kb']}KB"
                kw = f" · 词:{','.join(x['keywords'][:3])}" if x["size_kb"] > 25 and x.get("keywords") else ""
                parts.append(f"{ref_wikilink(x['id'])}（{sz}{kw}）")
            return "<br>".join(parts)

        cov = "✅ 双轨齐备" if (facts and peds) else ("⚠️ 缺教学源" if facts else "⚠️ 缺事实源")
        lines.append(f"| {lno} | {fmt_cell(facts)} | {fmt_cell(peds)} | {cov} |")

    # 三、全部参考资料台账
    lines.extend([
        "",
        "## 三、全部参考资料台账",
        "",
        "| 资料（点击离线阅读） | 轨道 | 绑定课 | 真实域名 & 信源评级 | 体积 / 结构 | 体检状态 |",
        "|---|---|---|---|---|---|",
    ])
    for r in records:
        link_cell = ref_wikilink(r["id"]) if r["status"] != "failed" else f"`ref-{r['id']}`"
        title_cell = f"{link_cell}<br>{r['title']}"
        lessons_cell = "、".join(r["lessons"]) if r["lessons"] else "通用"
        dom = normalize_domain(r["final_url"]) or "local"
        tier_cell = f"`{dom}`<br>{r['tier']}"
        if r["status"] == "failed":
            stat_cell = "—"
            qa_cell = f"❌ 失败：{r['error'][:80]}"
        else:
            stat_cell = f"{r['size_kb']} KB · {r['chars']} 字<br>代码块 {r['code_blocks']} · 表格 {r['tables']}"
            qa_cell = "⚠️ " + "；".join(r["warnings"]) if r["warnings"] else "✅ 通过"
        lines.append(f"| {title_cell} | {r['track']} | {lessons_cell} | {tier_cell} | {stat_cell} | {qa_cell} |")

    return fix_table_pipes("\n".join(lines)) + "\n"


def detect_vault_root(project_dir: Path, explicit_vault: str | None) -> Path:
    if explicit_vault:
        return Path(explicit_vault).resolve()
    cur = project_dir.resolve()
    for p in [cur, *cur.parents]:
        if (p / ".obsidian").is_dir():
            return p
    return cur.parent


def main() -> int:
    configure_stdio()
    parser = argparse.ArgumentParser(description="学习工作流 0-Token 本地参考资料抓取与质量体检")
    parser.add_argument("--project", required=True, help="学习项目目录路径（绝对路径或相对库根路径）")
    parser.add_argument("--vault", default="", help="Obsidian 库根目录（可选，默认自动向上查找 .obsidian）")
    parser.add_argument("--manifest", default="", help="清单.json 路径（默认 <项目>/资料/参考/清单.json）")
    parser.add_argument("--module", default="", help="仅抓取指定模块名包含该子串的条目")
    parser.add_argument("--force", action="store_true", help="即使本地已有 ref-*.md 也强制重新抓取")
    args = parser.parse_args()

    proj_in = Path(args.project)
    if args.vault and not proj_in.is_absolute():
        project_dir = (Path(args.vault) / proj_in).resolve()
    else:
        project_dir = proj_in.resolve()

    if not project_dir.is_dir():
        print(f"ERROR: 项目目录不存在：{project_dir}", file=sys.stderr)
        return 2

    vault_root = detect_vault_root(project_dir, args.vault or None)
    try:
        project_rel = project_dir.relative_to(vault_root).as_posix()
        if project_rel == ".":
            project_rel = ""
    except ValueError:
        project_rel = ""

    ref_dir = project_dir / "资料" / "参考"
    ref_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = Path(args.manifest).resolve() if args.manifest else (ref_dir / "清单.json")
    if not manifest_path.is_file():
        print(f"ERROR: 找不到参考清单文件：{manifest_path}", file=sys.stderr)
        return 2

    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    items = manifest.get("items") or []
    today = datetime.date.today().strftime("%Y-%m-%d")
    pandoc_path = find_pandoc()
    git_path = find_git()

    records: list[dict] = []
    ok_cnt = skipped_cnt = warn_cnt = fail_cnt = 0

    for item in items:
        rid = safe_id(item.get("id") or item.get("title"))
        title = str(item.get("title") or rid).strip()
        kind = str(item.get("kind") or "web").lower().strip()
        module = str(item.get("module") or "").strip()
        lessons = format_lessons(item.get("lessons"))
        tzh = track_zh(item.get("track"))
        keywords = [str(k).strip() for k in (item.get("keywords") or []) if str(k).strip()]
        ref_path = ref_dir / f"ref-{rid}.md"

        need_fetch = args.force or not ref_path.is_file() or ref_path.stat().st_size < 100
        if args.module and args.module not in module:
            need_fetch = False

        if not need_fetch and ref_path.is_file():
            info = inspect_existing_ref(ref_path)
            final_url = info["final_url"] or str(item.get("url") or item.get("source_url") or "")
            tier_label, warnings = classify_source_tier(final_url, kind)
            if kind != "pdf_link" and info["chars"] < 400:
                warnings.append(f"正文过短（仅 {info['chars']} 字，疑似动态空壳或目录页）")
            skipped_cnt += 1
            if warnings:
                warn_cnt += 1
            records.append({
                "id": rid, "title": title, "track": tzh, "module": module,
                "lessons": lessons, "keywords": keywords, "final_url": final_url,
                "tier": tier_label, "engine": info["engine"], "status": "skipped",
                "warnings": warnings, "error": "", "chars": info["chars"],
                "size_kb": info["size_kb"], "code_blocks": info["code_blocks"],
                "tables": info["tables"],
            })
            print(f"[SKIP] ref-{rid}.md ({info['size_kb']} KB)")
            continue

        try:
            if kind == "git":
                res = fetch_git_item(item, git_path, pandoc_path)
            elif kind in ("pdf_link", "local_link"):
                res = fetch_pdf_link_item(item, project_dir)
            else:
                res = fetch_web_item(item, pandoc_path)

            md = res["markdown"]
            final_url = res["final_url"]
            engine = res["engine"]
            raw_pre = res.get("raw_pre_count", 0)
            chars = len(md.strip())
            cb = count_code_blocks(md)
            tb = count_tables(md)

            tier_label, warnings = classify_source_tier(final_url, kind)
            if kind not in ("pdf_link", "local_link") and chars < 400:
                warnings.append(f"正文过短（仅 {chars} 字，疑似前端动态渲染空壳或目录页）")
            if raw_pre >= 1 and cb == 0:
                warnings.append(f"代码块丢失告警（原网页含 {raw_pre} 个 <pre>，转换后围栏为 0）")

            write_ref_file(ref_path, project_rel, item, md, final_url, engine, tier_label, warnings, today)
            size_kb = round(ref_path.stat().st_size / 1024, 1)
            ok_cnt += 1
            if warnings:
                warn_cnt += 1
            records.append({
                "id": rid, "title": title, "track": tzh, "module": module,
                "lessons": lessons, "keywords": keywords, "final_url": final_url,
                "tier": tier_label, "engine": engine, "status": "ok",
                "warnings": warnings, "error": "", "chars": chars,
                "size_kb": size_kb, "code_blocks": cb, "tables": tb,
            })
            tag = "WARN" if warnings else "OK"
            print(f"[{tag}] ref-{rid}.md ({size_kb} KB, {engine}, 代码块={cb}, 表格={tb})")
        except Exception as exc:
            fail_cnt += 1
            err_msg = str(exc).replace("\n", " ").strip()
            fallback_url = str(item.get("url") or item.get("repo") or item.get("local_path") or "")
            tier_label, _ = classify_source_tier(fallback_url, kind)
            records.append({
                "id": rid, "title": title, "track": tzh, "module": module,
                "lessons": lessons, "keywords": keywords, "final_url": fallback_url,
                "tier": tier_label, "engine": "failed", "status": "failed",
                "warnings": [], "error": err_msg, "chars": 0,
                "size_kb": 0.0, "code_blocks": 0, "tables": 0,
            })
            print(f"[FAIL] ref-{rid}.md: {err_msg}", file=sys.stderr)

    index_path = ref_dir / "目录.md"
    index_md = build_index_md(project_rel, records, today)
    index_path.write_text(index_md, encoding="utf-8", newline="\n")

    summary = {
        "total": len(records),
        "ok": ok_cnt,
        "skipped": skipped_cnt,
        "warn": warn_cnt,
        "failed": fail_cnt,
        "index_rel": f"{project_rel}/资料/参考/目录.md" if project_rel else "资料/参考/目录.md",
        "pandoc": bool(pandoc_path),
        "trafilatura": trafilatura is not None,
    }
    print("FETCH_REFS_JSON:" + json.dumps(summary, ensure_ascii=False))
    return 0 if fail_cnt == 0 or (ok_cnt + skipped_cnt) > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
