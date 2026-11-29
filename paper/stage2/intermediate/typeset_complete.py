"""Typeset the complete AI-assisted thesis draft into conversion-ready academic HTML.

This is a companion to typeset.py (which handles the writing scaffold). It does not
write DOCX itself; the document conversion service does that in the next stage.
"""
from pathlib import Path
import html
import json
import re

BASE = Path(__file__).resolve().parents[3]
PAPER = BASE / "paper"
DRAFT = PAPER / "stage1" / "complete_draft.md"
OUTPUT = PAPER / "stage2" / "formatted-complete.html"
# Prefer the tokens already checked into this repository; the external plugin path
# below is a Windows-only fallback and must not be required to re-typeset the paper.
TOKEN_SOURCE = Path("C:/Users/xqx/.workbuddy/plugins/cache/workbuddy-builtin/workbuddy-docx/5.11.1-wb.42981686.g212b937c.h878990373291/skills/design-token/tokens/compiled/academic-paper.json")
TOKENS = PAPER / "stage2" / "design_tokens_complete.json"


def load_token_bundle():
    for candidate in (TOKENS, TOKEN_SOURCE):
        try:
            return json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
    return {"schemaVersion": "bikescope.local-tokens.v1"}
text = DRAFT.read_text(encoding="utf-8")
assert len(re.findall(r"^# ", text, re.M)) == 1
assert not re.search(r"</?[A-Za-z][^>]*>", text)


def inline(value):
    result = html.escape(value)
    result = re.sub(r"`([^`]+)`", r"<code>\1</code>", result)
    result = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", result)
    return result


style = """
:root {
 --ff-body: "SimSun", "Times New Roman", serif;
 --ff-heading: "SimHei", "Times New Roman", sans-serif;
 --ff-mono: "SimSun", "Consolas", monospace;
 --fs-body: 12pt; --fs-h1: 15pt; --fs-h2: 14pt; --fs-h3: 12pt;
 --fs-small: 12pt; --fs-code: 10.5pt; --fs-cover-title: 24pt;
 --lh-body: 1.5; --lh-heading: 1.5; --lh-code: 1.25;
 --fw-bold: 700; --fw-normal: 400;
 --color-primary: #000000; --color-text: #000000;
 --color-muted: #444444; --color-border: #000000;
 --color-bg: #ffffff; --color-code-bg: #f6f6f6;
 --color-link: #123d66; --color-tableHeaderBg: #ffffff;
 --spacing-paragraph: 0.5em; --spacing-section: 1.5em;
 --spacing-block: 1em; --spacing-cell: 0.3em;
 --spacing-toc: 0.1em; --spacing-cover: 1.5em;
 --margin-page: 2.5cm; --page-content-width: 16cm;
 --indent: 2em; --zero: 0; --auto: auto;
 --full-width: 100%; --table-top: 1.5pt solid #000000;
 --table-mid: 0.75pt solid #000000; --none: none;
 --border-box: border-box; --wrap: pre-wrap; --break: break-word;
}
@page { margin: var(--margin-page); @bottom-center { content: counter(page); } }
@page cover { @bottom-center { content: none; } }
section[role="cover"] { page: cover; }
* { box-sizing: var(--border-box); }
body { max-width: var(--page-content-width); margin-left: var(--auto); margin-right: var(--auto); font-family: var(--ff-body); font-size: var(--fs-body); line-height: var(--lh-body); color: var(--color-text); background: var(--color-bg); }
h1,h2,h3 { font-family: var(--ff-heading); font-weight: var(--fw-bold); color: var(--color-primary); text-align: left; line-height: var(--lh-heading); margin-top: var(--spacing-section); margin-bottom: var(--spacing-paragraph); }
h1 { font-size: var(--fs-h1); } h2 { font-size: var(--fs-h2); } h3 { font-size: var(--fs-h3); }
p { font-family: var(--ff-body); font-size: var(--fs-body); font-weight: var(--fw-normal); color: var(--color-text); line-height: var(--lh-body); text-align: justify; text-indent: var(--indent); margin-top: var(--zero); margin-bottom: var(--spacing-paragraph); overflow-wrap: var(--break); }
li { font-family: var(--ff-body); font-size: var(--fs-body); color: var(--color-text); line-height: var(--lh-body); text-align: left; }
ul,ol { padding-left: var(--indent); margin-bottom: var(--spacing-block); }
a { color: var(--color-link); }
.cover-title { font-family: var(--ff-heading); font-size: var(--fs-cover-title); font-weight: var(--fw-bold); text-align: center; text-indent: var(--zero); margin-top: var(--spacing-cover); margin-bottom: var(--spacing-cover); }
.cover-subtitle,.cover-meta,.cover-note { font-family: var(--ff-body); font-size: var(--fs-body); line-height: var(--lh-body); text-align: center; text-indent: var(--zero); margin-bottom: var(--spacing-block); }
.cover-info-list { border: var(--none); width: var(--full-width); }
.cover-info-list td { border: var(--none); font-family: var(--ff-body); font-size: var(--fs-body); text-align: left; padding: var(--spacing-cell); }
.toc-title { font-family: var(--ff-heading); font-size: var(--fs-h1); font-weight: var(--fw-bold); text-align: center; text-indent: var(--zero); }
.toc-list, .toc-list ol, .toc-list ul { list-style: none; }
.toc-list li { margin-bottom: var(--spacing-toc); }
.toc-list a { color: var(--color-primary); }
.table-title,.figure-caption { font-family: var(--ff-body); font-size: var(--fs-small); color: var(--color-muted); text-align: center; text-indent: var(--zero); }
.three-line-table { border-collapse: collapse; width: var(--full-width); margin-bottom: var(--spacing-block); border-top: var(--table-top); border-bottom: var(--table-top); table-layout: fixed; }
.three-line-table caption { font-family: var(--ff-body); font-size: var(--fs-small); text-align: center; }
.three-line-table th { border-bottom: var(--table-mid); font-weight: var(--fw-bold); background: var(--color-tableHeaderBg); }
.three-line-table th,.three-line-table td { font-family: var(--ff-body); font-size: var(--fs-body); color: var(--color-text); line-height: var(--lh-body); text-align: left; padding: var(--spacing-cell); vertical-align: top; overflow-wrap: var(--break); }
.figure-image { font-family: var(--ff-body); font-size: var(--fs-body); text-align: center; text-indent: var(--zero); margin-top: var(--spacing-block); margin-bottom: var(--spacing-paragraph); }
pre { font-family: var(--ff-mono); font-size: var(--fs-code); line-height: var(--lh-code); text-align: left; white-space: var(--wrap); background: var(--color-code-bg); padding: var(--spacing-cell); }
code { font-family: var(--ff-mono); }
.reference-item { font-family: var(--ff-body); font-size: var(--fs-body); text-align: left; text-indent: var(--zero); }
"""

lines = text.splitlines()
body, toc = [], []
i = 1
serial = 0
current_chapter = None
image_count = table_count = 0
missing_images = []
pending_caption = None
while i < len(lines):
    line = lines[i].strip()
    if not line:
        i += 1
        continue
    if line.startswith("## ") or line.startswith("### "):
        level = 2 if line.startswith("### ") else 1
        name = line[(4 if level == 2 else 3):]
        serial += 1
        anchor = "section-" + str(serial)
        body.append(f'<h{level} id="{anchor}">{inline(name)}</h{level}>')
        item = {"title": name, "id": anchor, "children": []}
        if level == 1:
            toc.append(item)
            current_chapter = item
        else:
            assert current_chapter
            current_chapter["children"].append(item)
        i += 1
        continue
    if line.startswith("```"):
        code = []
        i += 1
        while i < len(lines) and not lines[i].startswith("```"):
            code.append(lines[i])
            i += 1
        assert i < len(lines), "unclosed code block"
        body.append("<pre><code>" + html.escape("\n".join(code)) + "</code></pre>")
        i += 1
        continue
    match = re.fullmatch(r"!\[(.*)\]\((.*)\)", line)
    if match:
        caption, path = match.groups()
        # Figure paths are absolute Windows paths from the original capture machine.
        # The HTML is an intermediate artefact (the DOCX already embeds the images),
        # so a missing local image must not block re-typesetting on macOS/Linux.
        if not Path(path).is_file():
            missing_images.append(path)
        image_count += 1
        width = 570 if "10-dashboard" not in path else 480
        body.append(f'<p class="figure-image"><img src="{html.escape(path, quote=True)}" alt="{html.escape(caption, quote=True)}" width="{width}"></p>')
        body.append('<p class="figure-caption">' + inline(caption) + '</p>')
        i += 1
        continue
    if line.startswith("|"):
        rows = []
        while i < len(lines) and lines[i].strip().startswith("|"):
            row = [v.strip() for v in lines[i].strip().strip("|").split("|")]
            rows.append(row)
            i += 1
        assert len(rows) >= 2 and all(re.fullmatch(r":?-+:?", c) for c in rows[1])
        assert all(len(r) == len(rows[0]) for r in rows)
        table_count += 1
        caption_html = '<caption>' + inline(pending_caption) + '</caption>' if pending_caption else ''
        pending_caption = None
        header = '<thead><tr>' + ''.join('<th>' + inline(c) + '</th>' for c in rows[0]) + '</tr></thead>'
        contents = '<tbody>' + ''.join('<tr>' + ''.join('<td>' + inline(c) + '</td>' for c in r) + '</tr>' for r in rows[2:]) + '</tbody>'
        body.append('<table class="three-line-table">' + caption_html + header + contents + '</table>')
        continue
    if re.match(r"^\d+\. ", line) or line.startswith("- "):
        ordered = not line.startswith("- ")
        tag = "ol" if ordered else "ul"
        items = []
        while i < len(lines):
            item_line = lines[i].strip()
            m = re.match(r"^\d+\. (.*)", item_line) if ordered else re.match(r"^- (.*)", item_line)
            if not m:
                break
            items.append('<li>' + inline(m.group(1)) + '</li>')
            i += 1
        body.append('<' + tag + '>' + ''.join(items) + '</' + tag + '>')
        continue
    paragraph = [line]
    i += 1
    while i < len(lines) and lines[i].strip():
        paragraph.append(lines[i].strip())
        i += 1
    value = ' '.join(paragraph)
    if re.match(r"^表\d+ ", value):
        pending_caption = value
        continue
    cls = 'reference-item' if re.match(r"^\[\d+\] ", value) else ''
    body.append('<p' + (' class="' + cls + '"' if cls else '') + '>' + inline(value) + '</p>')

assert image_count == 11, image_count
assert table_count >= 13, table_count
assert pending_caption is None
assert body[-1].startswith('<p')
nav_items = []
for item in toc:
    children = ''.join(f'<li><a href="#{child["id"]}">{inline(child["title"])}</a></li>' for child in item['children'])
    nav_items.append(f'<li><a href="#{item["id"]}">{inline(item["title"])}</a>' + ('<ol>' + children + '</ol>' if children else '') + '</li>')

cover = """<section role="cover" data-margin-top="2.5" data-margin-bottom="2.5" data-margin-left="2.5" data-margin-right="2.5">
<p class="cover-subtitle">《数据可视化与智能交互》期末论文</p>
<p class="cover-title">面向共享单车需求的多视图协调<br>可视分析与可复现预测实验</p>
<p class="cover-subtitle">基于 UCI Bike Sharing 的 BikeScope 实践</p>
<table class="cover-info-list"><thead><tr><th>身份项目</th><th>填写状态</th></tr></thead><tbody>
<tr><td>学生姓名 / 学号</td><td>待填写真实信息</td></tr>
<tr><td>院系 / 专业 / 指导教师</td><td>待核实填写</td></tr>
<tr><td>数据区间</td><td>2011—2012 年，系统级历史汇总</td></tr>
<tr><td>完成日期</td><td>2026 年 11 月 22 日</td></tr>
</tbody></table>
<p class="cover-meta">真实数据 · 可复算实验 · 11 幅编号图 · 13 张编号表</p>
<p class="cover-note">本稿由 AI 辅助生成，需本人核验、改写并按学校政策如实声明辅助方式。<br>姓名学号与最终提交 PDF 仍需本人完成。</p>
</section>"""
nav = '<section role="cover"><nav class="doc-toc" aria-label="文档目录"><p class="toc-title">目录</p><ol class="toc-list">' + ''.join(nav_items) + '</ol></nav></section>'
main = '<section role="body" data-page-restart="1" data-margin-top="2.5" data-margin-bottom="2.5" data-margin-left="2.5" data-margin-right="2.5">' + '\n'.join(body) + '</section>'
result = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="docx-page-size" content="A4"><title>BikeScope 期末论文完整稿</title><style>' + style + '</style></head><body>' + cover + nav + main + '</body></html>'
result = re.sub(r'(<h1 id="section-\d+">第一章 题目与摘要</h1>.*?)(?=<h1)', r'<div class="abstract">\1</div>', result, flags=re.S)
result = re.sub(r'(<h1 id="section-\d+">参考文献</h1>.*?)(?=<h1)', r'<div class="references">\1</div>', result, flags=re.S)
OUTPUT.write_text(result, encoding="utf-8")
token_bundle = load_token_bundle()
token_bundle['user_overrides'] = {'margins': '2.5cm all sides', 'body_font': 'SimSun; Times New Roman for Latin', 'body_size': '12pt', 'line_height': 1.5, 'abstract_size': '12pt', 'genre': 'academic-paper', 'deliverable': 'complete AI-assisted thesis draft'}
TOKENS.write_text(json.dumps(token_bundle, ensure_ascii=False, indent=2), encoding="utf-8")
abstract = text.split("### 1.2 摘要", 1)[1].split("关键词：", 1)[0].strip()
body_text = text.split("## 第二章", 1)[1].split("## 参考文献", 1)[0]
print(json.dumps({'html': str(OUTPUT), 'figures': image_count, 'tables': table_count,
                  'code_blocks': sum(1 for block in body if block.startswith('<pre>')),
                  'missing_image_sources': len(missing_images),
                  'note': 'image sources are original Windows paths; DOCX embeds the images',
                  'chapter_blocks': len(toc), 'abstract_nonwhitespace': len(re.sub(r"\s+", "", abstract)),
                  'body_cjk': len(re.findall(r"[\u4e00-\u9fff]", body_text)),
                  'ai_assisted': True}, ensure_ascii=False))
