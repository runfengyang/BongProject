#!/usr/bin/env python3
"""kimi-ppt local MCP server: create .pptx from structured specs, edit text losslessly (pptx-surgical), render previews.

Pure stdlib JSON-RPC over newline-delimited stdio (MCP stdio transport), plus a --call CLI mode for direct shell use.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

PLUGIN_DIR = os.path.dirname(os.path.abspath(__file__))
SURGICAL_DIR = os.path.join(PLUGIN_DIR, 'scripts', 'surgical')
SLIDES_BIN = ''

TOOLS = [
    {
        'name': 'ppt_create',
        'description': 'Create a styled 16:9 .pptx presentation from a structured JSON slide spec (layouts: title, section, content, two_col, table, image, quote).',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'output': {'type': 'string', 'description': 'Absolute output .pptx path'},
                'title': {'type': 'string', 'description': 'Presentation title metadata'},
                'theme': {'type': 'object', 'description': 'Optional { primary, accent, bg, text, muted, soft, font } hex colors and font name'},
                'slides': {
                    'type': 'array',
                    'description': 'Slide specs; first slide defaults to title layout',
                    'items': {
                        'type': 'object',
                        'properties': {
                            'layout': {'type': 'string', 'enum': ['title', 'section', 'content', 'two_col', 'table', 'image', 'quote'], 'description': 'Slide layout (default title for first slide, content otherwise)'},
                            'title': {'type': 'string'},
                            'subtitle': {'type': 'string'},
                            'lead': {'type': 'string'},
                            'num': {'type': 'string', 'description': 'Section number text e.g. 01'},
                            'bullets': {'type': 'array', 'items': {'type': ['string', 'object']}, 'description': 'Strings or {text, level(0-2), bold}'},
                            'left': {'type': ['array', 'object'], 'description': 'Left column bullets array or {title, bullets}'},
                            'right': {'type': ['array', 'object'], 'description': 'Right column bullets array or {title, bullets}'},
                            'headers': {'type': 'array', 'items': {'type': 'string'}},
                            'rows': {'type': 'array', 'items': {'type': 'array'}},
                            'col_widths': {'type': 'array', 'items': {'type': 'number'}},
                            'image': {'type': 'string', 'description': 'Absolute path to local image'},
                            'caption': {'type': 'string'},
                            'quote': {'type': 'string'},
                            'source': {'type': 'string'},
                            'takeaway': {'type': 'string', 'description': 'Bottom highlight box text'},
                            'notes': {'type': 'string', 'description': 'Speaker notes'}
                        }
                    }
                }
            },
            'required': ['output', 'slides']
        }
    },
    {
        'name': 'ppt_outline',
        'description': 'Read an existing .pptx slide list, text addresses (s1#p0 ...) and warnings via pptx-surgical prep.py without modifying the file.',
        'inputSchema': {
            'type': 'object',
            'properties': {'path': {'type': 'string', 'description': 'Absolute .pptx path'}, 'slide': {'type': 'integer', 'description': 'Optional single 1-based slide number'}},
            'required': ['path']
        }
    },
    {
        'name': 'ppt_edit',
        'description': 'Losslessly edit text in an existing .pptx via pptx-surgical ops ({"id":"s1#p0","text":"..."} or {"slide":1,"find":"...","replace":"..."}), preserving embedded parts, then verify structure.',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'path': {'type': 'string', 'description': 'Absolute .pptx path'},
                'ops': {'type': 'array', 'items': {'type': 'object'}, 'description': 'Surgical edit operations'},
                'dry_run': {'type': 'boolean', 'description': 'Only preview changes without writing'}
            },
            'required': ['path', 'ops']
        }
    },
    {
        'name': 'ppt_render',
        'description': 'Render .pptx pages to PNG images locally (via kimi-slides screenshot) so you can visually inspect layout and Chinese text.',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'path': {'type': 'string', 'description': 'Absolute .pptx path'},
                'pages': {'type': 'string', 'description': 'Page spec like all or 1,3 or 2-5 (default all)'},
                'out_dir': {'type': 'string', 'description': 'Output directory for PNGs'}
            },
            'required': ['path']
        }
    }
]


def _hex_rgb(value, default):
    from pptx.dml.color import RGBColor
    s = str(value or '').strip().lstrip('#')
    if len(s) == 6:
        try:
            return RGBColor.from_string(s.upper())
        except Exception:
            pass
    return RGBColor.from_string(default)


def _set_run(run, font_name, size_pt, bold=False, color=None):
    from pptx.util import Pt
    from pptx.oxml.ns import qn
    from lxml import etree
    run.font.name = font_name
    run.font.size = Pt(size_pt)
    run.font.bold = bool(bold)
    if color is not None:
        run.font.color.rgb = color
    rPr = run._r.get_or_add_rPr()
    for tag in ('a:ea', 'a:cs'):
        el = rPr.find(qn(tag))
        if el is None:
            el = etree.SubElement(rPr, qn(tag))
        el.set('typeface', font_name)


def _add_textbox(slide, x, y, w, h):
    from pptx.util import Inches
    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = box.text_frame
    tf.word_wrap = True
    tf.margin_left = Inches(0.04)
    tf.margin_right = Inches(0.04)
    tf.margin_top = Inches(0.03)
    tf.margin_bottom = Inches(0.03)
    return tf


def _fill_bullets(tf, bullets, font_name, text_color, muted_color, base_pt=18):
    from pptx.util import Pt
    if not isinstance(bullets, list):
        bullets = [bullets] if bullets else []
    items = bullets if bullets else ['（待补充内容）']
    first = True
    for item in items:
        level = 0
        text = ''
        bold = False
        if isinstance(item, dict):
            level = int(item.get('level') or 0)
            text = str(item.get('text') or item.get('title') or '')
            bold = bool(item.get('bold'))
        else:
            text = str(item)
        level = max(0, min(2, level))
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        prefix = '• ' if level == 0 else ('– ' if level == 1 else '· ')
        run = p.add_run()
        run.text = prefix + text
        size = base_pt if level == 0 else (base_pt - 2.5 if level == 1 else base_pt - 4)
        _set_run(run, font_name, size, bold=bold or level == 0, color=text_color if level == 0 else muted_color)
        p.line_spacing = 1.22
        p.space_after = Pt(10 if level == 0 else 6)
        pPr = p._p.get_or_add_pPr()
        pPr.set('marL', str(274320 + level * 228600))
        pPr.set('indent', str(-228600))


def _add_bar(slide, x, y, w, h, color):
    from pptx.util import Inches
    from pptx.enum.shapes import MSO_SHAPE
    shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    shape.fill.solid()
    shape.fill.fore_color.rgb = color
    shape.line.fill.background()
    return shape


def _add_takeaway(slide, text, font_name, primary, light):
    from pptx.util import Inches, Pt
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
    box = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(0.72), Inches(6.2), Inches(11.88), Inches(0.82))
    box.fill.solid()
    box.fill.fore_color.rgb = light
    box.line.fill.background()
    tf = box.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf.margin_left = Inches(0.18)
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.LEFT
    run = p.add_run()
    run.text = str(text)
    _set_run(run, font_name, 14, bold=True, color=primary)


def _col_items(obj, fallback_title):
    if isinstance(obj, dict):
        return obj.get('title') or fallback_title, obj.get('bullets') or obj.get('items') or []
    if isinstance(obj, list):
        return fallback_title, obj
    return fallback_title, [obj] if obj else []


def tool_ppt_create(args):
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.enum.shapes import MSO_SHAPE
    from PIL import Image

    output = os.path.abspath(str(args.get('output') or '').strip())
    if not output:
        raise ValueError('output 不能为空')
    if not output.lower().endswith('.pptx'):
        output += '.pptx'
    slides_spec = args.get('slides') or []
    if not isinstance(slides_spec, list) or not slides_spec:
        raise ValueError('slides 至少包含一页')
    theme = args.get('theme') or {}
    font_name = str(theme.get('font') or 'PingFang SC')
    primary = _hex_rgb(theme.get('primary'), '1F4E79')
    accent = _hex_rgb(theme.get('accent'), '2E86DE')
    bg = _hex_rgb(theme.get('bg'), 'FFFFFF')
    text_color = _hex_rgb(theme.get('text'), '1F2328')
    muted = _hex_rgb(theme.get('muted'), '5B6470')
    white = _hex_rgb('#FFFFFF', 'FFFFFF')
    soft = _hex_rgb(theme.get('soft'), 'EEF3FA')

    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    prs.core_properties.title = str(args.get('title') or '')

    for idx, spec in enumerate(slides_spec):
        if not isinstance(spec, dict):
            spec = {'title': str(spec), 'bullets': []}
        layout = str(spec.get('layout') or ('title' if idx == 0 else 'content')).lower()
        slide = prs.slides.add_slide(blank)
        slide.background.fill.solid()
        slide.background.fill.fore_color.rgb = bg

        if layout == 'title':
            slide.background.fill.fore_color.rgb = primary
            _add_bar(slide, 0.95, 2.05, 1.4, 0.08, accent)
            tf = _add_textbox(slide, 0.92, 2.35, 11.4, 1.8)
            r = tf.paragraphs[0].add_run()
            r.text = str(spec.get('title') or args.get('title') or '演示文稿')
            _set_run(r, font_name, 38, bold=True, color=white)
            sub = spec.get('subtitle') or spec.get('author') or ''
            if sub:
                st = _add_textbox(slide, 0.95, 4.2, 11.2, 1.2)
                sr = st.paragraphs[0].add_run()
                sr.text = str(sub)
                _set_run(sr, font_name, 20, color=_hex_rgb('#DCE8F5', 'DCE8F5'))
            _add_bar(slide, 0, 7.32, 13.333, 0.18, accent)
        elif layout == 'section':
            slide.background.fill.fore_color.rgb = _hex_rgb('#F5F7FA', 'F5F7FA')
            num = str(spec.get('num') or spec.get('index') or f'{idx + 1:02d}')
            nt = _add_textbox(slide, 0.9, 1.6, 11.5, 1.2)
            nr = nt.paragraphs[0].add_run()
            nr.text = num
            _set_run(nr, font_name, 48, bold=True, color=accent)
            tt = _add_textbox(slide, 0.9, 3.0, 11.5, 1.4)
            tr = tt.paragraphs[0].add_run()
            tr.text = str(spec.get('title') or '')
            _set_run(tr, font_name, 32, bold=True, color=primary)
            _add_bar(slide, 0.95, 4.55, 2.2, 0.07, accent)
            if spec.get('subtitle'):
                st = _add_textbox(slide, 0.9, 4.85, 11.2, 0.8)
                sr = st.paragraphs[0].add_run()
                sr.text = str(spec['subtitle'])
                _set_run(sr, font_name, 16, color=muted)
        else:
            title_text = str(spec.get('title') or '')
            if title_text:
                tf = _add_textbox(slide, 0.72, 0.45, 11.9, 0.85)
                r = tf.paragraphs[0].add_run()
                r.text = title_text
                _set_run(r, font_name, 26, bold=True, color=primary)
                _add_bar(slide, 0.74, 1.34, 1.2, 0.06, accent)
            lead = spec.get('lead') or spec.get('subtitle')
            top_y = 1.62
            if lead:
                lt = _add_textbox(slide, 0.72, 1.48, 11.9, 0.5)
                lr = lt.paragraphs[0].add_run()
                lr.text = str(lead)
                _set_run(lr, font_name, 14, color=muted)
                top_y = 2.02

            if layout == 'two_col':
                lt_title, l_items = _col_items(spec.get('left'), spec.get('left_title') or '左侧')
                rt_title, r_items = _col_items(spec.get('right'), spec.get('right_title') or '右侧')
                for x0, htxt, items in ((0.72, lt_title, l_items), (6.85, rt_title, r_items)):
                    card = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x0), Inches(top_y), Inches(5.75), Inches(5.9 - top_y + 0.9))
                    card.fill.solid()
                    card.fill.fore_color.rgb = soft
                    card.line.fill.background()
                    hbox = _add_textbox(slide, x0 + 0.22, top_y + 0.16, 5.3, 0.5)
                    hr = hbox.paragraphs[0].add_run()
                    hr.text = str(htxt)
                    _set_run(hr, font_name, 17, bold=True, color=primary)
                    btf = _add_textbox(slide, x0 + 0.2, top_y + 0.78, 5.35, 5.1 - top_y)
                    _fill_bullets(btf, items, font_name, text_color, muted, base_pt=15.5)
            elif layout == 'table':
                headers = spec.get('headers') or []
                rows = spec.get('rows') or []
                ncols = max([len(headers)] + [len(r) for r in rows] + [1])
                nrows = max(1, len(rows)) + (1 if headers else 0)
                tbl_h = min(4.6, 0.48 * nrows + 0.15)
                shape = slide.shapes.add_table(nrows, ncols, Inches(0.72), Inches(top_y), Inches(11.9), Inches(tbl_h))
                table = shape.table
                ratios = spec.get('col_widths')
                if isinstance(ratios, list) and len(ratios) == ncols and sum(float(x) for x in ratios) > 0:
                    total = sum(float(x) for x in ratios)
                    for ci, ratio in enumerate(ratios):
                        table.columns[ci].width = Inches(11.9 * float(ratio) / total)
                r_start = 0
                if headers:
                    for ci in range(ncols):
                        cell = table.cell(0, ci)
                        cell.fill.solid()
                        cell.fill.fore_color.rgb = primary
                        cell.text = str(headers[ci]) if ci < len(headers) else ''
                        for p in cell.text_frame.paragraphs:
                            for r in p.runs:
                                _set_run(r, font_name, 13, bold=True, color=white)
                    r_start = 1
                for ri, row in enumerate(rows):
                    for ci in range(ncols):
                        cell = table.cell(ri + r_start, ci)
                        cell.fill.solid()
                        cell.fill.fore_color.rgb = _hex_rgb('#F7F9FC' if ri % 2 == 0 else 'FFFFFF', 'F7F9FC' if ri % 2 == 0 else 'FFFFFF')
                        cell.text = str(row[ci]) if ci < len(row) else ''
                        for p in cell.text_frame.paragraphs:
                            for r in p.runs:
                                _set_run(r, font_name, 12.5, bold=False, color=text_color)
            elif layout == 'image':
                img = str(spec.get('image') or spec.get('src') or '')
                bullets = spec.get('bullets') or []
                if bullets:
                    btf = _add_textbox(slide, 0.72, top_y, 4.5, 5.2 - top_y + 0.8)
                    _fill_bullets(btf, bullets, font_name, text_color, muted, base_pt=16)
                    bx, bw = 5.5, 7.1
                else:
                    bx, bw = 0.72, 11.9
                by, bh = top_y, 5.4 - top_y + 0.4
                if img and os.path.exists(img):
                    try:
                        with Image.open(img) as im:
                            iw, ih = im.size
                        scale = min((bw * 914400) / iw, (bh * 914400) / ih)
                        pw = iw * scale / 914400.0
                        ph = ih * scale / 914400.0
                        slide.shapes.add_picture(img, Inches(bx + (bw - pw) / 2), Inches(by + (bh - ph) / 2), width=Inches(pw), height=Inches(ph))
                    except Exception as exc:
                        et = _add_textbox(slide, bx, by, bw, 1.0)
                        er = et.paragraphs[0].add_run()
                        er.text = f'图片载入失败：{exc}'
                        _set_run(er, font_name, 14, color=muted)
                else:
                    et = _add_textbox(slide, bx, by, bw, 1.0)
                    er = et.paragraphs[0].add_run()
                    er.text = f'图片路径不存在：{img}'
                    _set_run(er, font_name, 14, color=muted)
                if spec.get('caption'):
                    ct = _add_textbox(slide, bx, 6.0, bw, 0.4)
                    cr = ct.paragraphs[0].add_run()
                    cr.text = str(spec['caption'])
                    _set_run(cr, font_name, 11, color=muted)
            elif layout == 'quote':
                qt = _add_textbox(slide, 1.3, 2.2, 10.7, 2.6)
                qr = qt.paragraphs[0].add_run()
                qr.text = str(spec.get('quote') or spec.get('text') or title_text)
                _set_run(qr, font_name, 26, bold=False, color=primary)
                qt.paragraphs[0].line_spacing = 1.4
                if spec.get('source'):
                    st = _add_textbox(slide, 1.3, 5.0, 10.7, 0.6)
                    sr = st.paragraphs[0].add_run()
                    sr.text = '—— ' + str(spec['source'])
                    _set_run(sr, font_name, 15, color=muted)
            else:
                btf = _add_textbox(slide, 0.72, top_y, 11.9, max(1.5, (5.95 if spec.get('takeaway') else 6.6) - top_y))
                _fill_bullets(btf, spec.get('bullets') or spec.get('items') or [], font_name, text_color, muted, base_pt=18)

            if spec.get('takeaway') and layout not in ('image',):
                _add_takeaway(slide, spec['takeaway'], font_name, primary, soft)

        notes = spec.get('notes')
        if notes:
            slide.notes_slide.notes_text_frame.text = str(notes)

    os.makedirs(os.path.dirname(output), exist_ok=True)
    prs.save(output)
    return {'ok': True, 'output': output, 'slides': len(slides_spec)}


def _run_cmd(cmd, timeout=120):
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return proc.returncode, (proc.stdout or '') + (proc.stderr or '')


def tool_ppt_outline(args):
    path = os.path.abspath(str(args.get('path') or ''))
    if not os.path.exists(path):
        raise ValueError(f'文件不存在：{path}')
    prep = os.path.join(SURGICAL_DIR, 'prep.py')
    cmd = [sys.executable, prep, path]
    if args.get('slide'):
        cmd += ['--slide', str(int(args['slide']))]
    rc, out = _run_cmd(cmd, 90)
    return {'ok': rc == 0, 'returncode': rc, 'text': out[:60000]}


def tool_ppt_edit(args):
    path = os.path.abspath(str(args.get('path') or ''))
    if not os.path.exists(path):
        raise ValueError(f'文件不存在：{path}')
    ops = args.get('ops')
    if not isinstance(ops, list) or not ops:
        raise ValueError('ops 必须是非空数组')
    fd, tmp = tempfile.mkstemp(prefix='ppt-ops-', suffix='.json')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(ops, f, ensure_ascii=False, indent=2)
        edit = os.path.join(SURGICAL_DIR, 'edit.py')
        cmd = [sys.executable, edit, path, '--ops', tmp]
        if args.get('dry_run'):
            cmd.append('--dry-run')
        rc, out = _run_cmd(cmd, 120)
        verify_out = ''
        if rc == 0 and not args.get('dry_run'):
            verify = os.path.join(SURGICAL_DIR, 'verify.py')
            vrc, verify_out = _run_cmd([sys.executable, verify, '--self', path], 90)
            if vrc != 0:
                rc = vrc
        return {'ok': rc == 0, 'returncode': rc, 'text': (out + '\n' + verify_out).strip()[:60000]}
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass


def tool_ppt_render(args):
    path = os.path.abspath(str(args.get('path') or ''))
    if not os.path.exists(path):
        raise ValueError(f'文件不存在：{path}')
    out_dir = os.path.abspath(args.get('out_dir') or (os.path.splitext(path)[0] + '_preview'))
    pages = str(args.get('pages') or 'all')
    if SLIDES_BIN and os.path.exists(SLIDES_BIN):
        cmd = [SLIDES_BIN, 'screenshot', path, '-o', out_dir, '-p', pages]
        rc, out = _run_cmd(cmd, 120)
        images = []
        if os.path.isdir(out_dir):
            images = sorted(os.path.join(out_dir, n) for n in os.listdir(out_dir) if n.lower().endswith(('.png', '.jpg', '.jpeg')))
        return {'ok': rc == 0 and bool(images), 'out_dir': out_dir, 'images': images[:40], 'count': len(images), 'log': out.strip()[-2000:]}
    return {'ok': False, 'out_dir': out_dir, 'images': [], 'log': '本机未找到 kimi-slides 本地渲染工具；PPT 文件本身已正常生成/保存，可用 PowerPoint/WPS 打开查看。'}


HANDLERS = {
    'ppt_create': tool_ppt_create,
    'ppt_outline': tool_ppt_outline,
    'ppt_edit': tool_ppt_edit,
    'ppt_render': tool_ppt_render,
}


def serve_stdio():
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        mid = msg.get('id')
        method = msg.get('method') or ''
        params = msg.get('params') or {}
        if mid is None:
            continue
        resp = {'jsonrpc': '2.0', 'id': mid}
        try:
            if method == 'initialize':
                resp['result'] = {
                    'protocolVersion': params.get('protocolVersion') or '2024-11-05',
                    'capabilities': {'tools': {}},
                    'serverInfo': {'name': 'kimi-ppt', 'version': '1.0.0'}
                }
            elif method == 'ping':
                resp['result'] = {}
            elif method == 'tools/list':
                resp['result'] = {'tools': TOOLS}
            elif method == 'tools/call':
                name = params.get('name') or ''
                fn = HANDLERS.get(name)
                if not fn:
                    resp['result'] = {'content': [{'type': 'text', 'text': f'未知工具：{name}'}], 'isError': True}
                else:
                    try:
                        result = fn(params.get('arguments') or {})
                        resp['result'] = {'content': [{'type': 'text', 'text': json.dumps(result, ensure_ascii=False) if isinstance(result, dict) else str(result)}], 'isError': bool(isinstance(result, dict) and result.get('ok') is False)}
                    except Exception as exc:
                        resp['result'] = {'content': [{'type': 'text', 'text': f'{name} 执行失败：{exc}'}], 'isError': True}
            else:
                resp['error'] = {'code': -32601, 'message': f'Method not found: {method}'}
        except Exception as exc:
            resp['error'] = {'code': -32603, 'message': str(exc)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + '\n')
        sys.stdout.flush()


def main():
    global PLUGIN_DIR, SURGICAL_DIR, SLIDES_BIN
    parser = argparse.ArgumentParser()
    parser.add_argument('--dir', default=PLUGIN_DIR)
    parser.add_argument('--slides-bin', default='')
    parser.add_argument('--call', default='')
    parser.add_argument('--json', default='')
    opts = parser.parse_args()
    PLUGIN_DIR = os.path.abspath(opts.dir)
    SURGICAL_DIR = os.path.join(PLUGIN_DIR, 'scripts', 'surgical')
    SLIDES_BIN = opts.slides_bin or os.environ.get('KIMI_SLIDES_BIN', '')
    if not SLIDES_BIN:
        for cand in (os.path.join(os.path.dirname(PLUGIN_DIR), 'bin', 'kimi-slides'), '/Applications/Kimi.app/Contents/Resources/resources/kimi-slides'):
            if os.path.exists(cand):
                SLIDES_BIN = cand
                break
    if opts.call:
        raw = opts.json or sys.stdin.read()
        payload = json.loads(raw or '{}')
        fn = HANDLERS.get(opts.call)
        if not fn:
            raise SystemExit(f'未知工具：{opts.call}')
        try:
            result = fn(payload)
            print(json.dumps(result, ensure_ascii=False))
            raise SystemExit(0 if result.get('ok', True) else 1)
        except SystemExit:
            raise
        except Exception as exc:
            print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False))
            raise SystemExit(1)
    serve_stdio()


if __name__ == '__main__':
    main()
