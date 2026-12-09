"""Build the backend-only stock reference from public listing files, never account data.

Usage: python3 scripts/refresh-stock-directory.py [--source-dir DIR]
An offline directory can contain the five source files named in SOURCES below.
ICU uconv supplies simplified Chinese aliases for HKEX traditional names.
"""
import argparse
import csv
import io
import json
import re
import shutil
import subprocess
import tempfile
import unicodedata
import zipfile
from collections import Counter
from pathlib import Path
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

SOURCES = {
    'cn.json': 'https://www.cninfo.com.cn/new/data/szse_stock.json',
    'hk-zh.xlsx': 'https://www.hkex.com.hk/chi/services/trading/securities/securitieslists/ListOfSecurities_c.xlsx',
    'hk-en.xlsx': 'https://www.hkex.com.hk/eng/services/trading/securities/securitieslists/ListOfSecurities.xlsx',
    'nasdaq.txt': 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt',
    'other.txt': 'https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt',
}
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'backend/src/watchlist/directory.json'
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def worksheet(path):
    with zipfile.ZipFile(path) as archive:
        strings = [''.join(el.itertext()) for el in ET.fromstring(archive.read('xl/sharedStrings.xml'))]
        rows = ET.fromstring(archive.read('xl/worksheets/sheet1.xml')).iter(NS + 'row')
        for row in rows:
            record = {}
            for cell in row.findall(NS + 'c'):
                value = cell.findtext(NS + 'v')
                if value:
                    col = re.match('[A-Z]+', cell.attrib['r'])[0]
                    record[col] = strings[int(value)] if cell.get('t') == 's' else value
            yield record


def hong_kong(folder):
    chinese = {r.get('A'): r for r in worksheet(folder / 'hk-zh.xlsx')}
    english = list(worksheet(folder / 'hk-en.xlsx'))
    header = next(r for r in english if r.get('A') == 'Stock Code')
    currency_col = next(k for k, v in header.items() if v == 'Trading Currency')
    equities = [r for r in english if r.get('D') in ('Equity Securities (Main Board)', 'Equity Securities (GEM)', 'Depositary Receipts')]
    trad = [chinese[r['A']]['B'] for r in equities]
    icu = shutil.which('uconv') or '/opt/homebrew/opt/icu4c/bin/uconv'
    simplified = subprocess.run([icu, '-x', 'Traditional-Simplified'], input='\n'.join(trad),
                                text=True, check=True, capture_output=True).stdout.splitlines()
    for r, old, name in zip(equities, trad, simplified, strict=True):
        ccy = {'RMB': 'CNY'}.get(r[currency_col], r[currency_col])
        if ccy not in ('HKD', 'USD', 'CNY') or chinese[r['A']].get('F') != r.get('F'):
            raise ValueError('Inconsistent HKEX listing')
        yield ['HK', r['A'], name, ccy, ' '.join(dict.fromkeys([r['B'], old] if old != name else [r['B']]))]


def mainland(folder):
    for r in json.loads((folder / 'cn.json').read_bytes())['stockList']:
        code, name = r['code'], r['zwjc']
        if r['category'] != 'A股' or not re.fullmatch(r'\d{6}', code) or '退' == name[-1:] or name.startswith('退市'):
            continue
        if code.startswith(('600', '601', '603', '605', '688')):
            venue = 'SH'
        elif code.startswith(('000', '001', '002', '003', '300', '301')):
            venue = 'SZ'
        elif code.startswith('920'):
            venue = 'BJ'
        else:
            continue
        yield [venue, code, name, 'CNY', r.get('pinyin', '')]


def america(folder):
    equity = re.compile(r'common (?:stock|shares?)|(?:ordinary|ord|registered|registry|class [A-C]) shares?|depos[io]tary (?:shares?|receipts?)|\b(?:ADSs?|ADRs?)\b|voting shares?|capital stock|shares? of beneficial interest', re.I)
    excluded = re.compile(r'warrants?|preferred|preference|\bunits?\b|\brights?\b|exchange.traded|\b(?:ETFs?|ETNs?|funds?)\b|closed.end|\bnotes?\b', re.I)
    venues = {'N': 'NYSE', 'A': 'AMEX', 'P': 'ARCA', 'Z': 'BATS', 'V': 'IEX', 'L': 'LTSE', 'X': 'TXSE'}
    for source in ('nasdaq.txt', 'other.txt'):
        for r in csv.DictReader(io.StringIO((folder / source).read_text()), delimiter='|'):
            name = r['Security Name'] or ''
            # Some NYSE records give only an issuer name (e.g. Visa, TSMC).
            issuer_only = re.fullmatch(r"[\w .,&'()/–-]+(?: Inc\.?| Corp\.?| Corporation| Company| Ltd\.?| Limited| plc| ASA)", name.strip(), re.I)
            if r['Test Issue'] != 'N' or r['ETF'] != 'N' or excluded.search(name) or not (equity.search(name) or issuer_only):
                continue
            code = r.get('Symbol') or r.get('ACT Symbol')
            venue = 'NASDAQ' if source == 'nasdaq.txt' else venues.get(r['Exchange'])
            if venue and re.fullmatch(r'[A-Z][A-Z0-9.\-]{0,14}', code):
                yield [venue, code, name.strip().split(' - ')[0], 'USD', '']


def build(folder):
    rows = sorted([*mainland(folder), *hong_kong(folder), *america(folder)])
    counts = Counter(r[0] for r in rows)
    if any(counts[v] < n for v, n in [('BJ', 100), ('SH', 1000), ('SZ', 1000), ('HK', 1500), ('NASDAQ', 1500), ('NYSE', 1000)]):
        raise ValueError(f'Incomplete public directory: {counts}')
    keys = {(r[0], r[1]) for r in rows}
    if len(keys) != len(rows):
        raise ValueError('Duplicate listing identity')
    lines = [json.dumps([unicodedata.normalize('NFKC', v).strip() for v in row], ensure_ascii=False, separators=(',', ':')) for row in rows]
    with tempfile.NamedTemporaryFile('w', dir=OUT.parent, delete=False, encoding='utf8') as tmp:
        tmp.write('[\n' + ',\n'.join(lines) + '\n]\n')
    Path(tmp.name).replace(OUT)
    print(dict(sorted(counts.items())))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', type=Path)
    args = parser.parse_args()
    if args.source_dir:
        build(args.source_dir)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for file, url in SOURCES.items():
                with urlopen(Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=35) as data:
                    (folder / file).write_bytes(data.read())
            build(folder)
