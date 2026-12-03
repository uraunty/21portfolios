#!/usr/bin/env python3
"""Rebuilds assets/content-map.json from the pages.

The admin page needs to know which keys exist and what each one says by
default, so it can show you a field with the real copy in it rather than an
empty box. Rather than making the browser fetch and parse twelve pages, that
list is built here from the source and shipped as one file.

Run this after editing any page's markup by hand:

    python3 tools/content-map.py

Editing copy through the admin page does not need it. The defaults live in
the HTML and only change when the HTML does.
"""
import glob, re, json, html, os, sys

PAGE_TITLES = {
    'site':    'Menu and footer (every page)',
    'index':   'Home',
    'work':    'Work',
    'abinci':  'Abinci case study',
    'pricing': 'Pricing',
    'faq':     'Questions',
    'propose': 'Start a project',
    'portal':  'Client portal',
    'terms':   'Terms',
    'privacy': 'Privacy',
    'sitemap': 'Sitemap',
    '404':     'Not found',
}
ORDER = list(PAGE_TITLES)
# Where a page lives when it is not at /<id>. vercel.json serves the rest
# without .html.
PAGE_URLS = {'index': '/', 'abinci': '/abinci-case-study'}

def main(root='.'):
    os.chdir(root)
    found = {}
    for path in sorted(glob.glob('*.html')):
        if path == 'admin.html':
            continue
        src = open(path, encoding='utf-8').read()
        for m in re.finditer(r'<(\w+)([^>]*?)\sdata-c(-src|-href)?="([^"]+)"([^>]*)>', src):
            tag, pre, kind, key, post = m.group(1), m.group(2), m.group(3) or '', m.group(4), m.group(5)
            kind = {'': 'text', '-src': 'image', '-href': 'link'}[kind]
            value = ''
            if kind == 'text':
                close = src.find('</%s>' % tag, m.end())
                if close != -1:
                    value = html.unescape(re.sub(r'<[^>]+>', '', src[m.end():close])).strip()
            else:
                attr = 'src' if kind == 'image' else 'href'
                hit = re.search(r'\s%s="([^"]*)"' % attr, pre + post)
                value = hit.group(1) if hit else ''
            # First page wins. Shared chrome is identical everywhere, so this
            # only matters for keys that repeat, where they are the same.
            found.setdefault(key, {'kind': kind, 'default': value})

    groups = {}
    for key, info in found.items():
        parts = key.split('.')
        page = parts[0]
        section = parts[1] if len(parts) > 1 else 'other'
        groups.setdefault(page, {}).setdefault(section, []).append(
            {'key': key, 'kind': info['kind'], 'default': info['default']})

    def page_rank(pid):
        return (ORDER.index(pid) if pid in ORDER else len(ORDER), pid)

    manifest = {'pages': []}
    for pid in sorted(groups, key=page_rank):
        secs = groups[pid]
        manifest['pages'].append({
            'id': pid,
            'title': PAGE_TITLES.get(pid, pid),
            'file': '' if pid == 'site' else PAGE_URLS.get(pid, '/' + pid),
            'sections': [{'id': s, 'fields': sorted(secs[s], key=lambda f: f['key'])}
                         for s in sorted(secs)],
        })

    out = 'assets/content-map.json'
    json.dump(manifest, open(out, 'w', encoding='utf-8'),
              ensure_ascii=False, separators=(',', ':'))
    fields = sum(len(s['fields']) for p in manifest['pages'] for s in p['sections'])
    print('%s: %d pages, %d fields, %d bytes'
          % (out, len(manifest['pages']), fields, os.path.getsize(out)))

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
