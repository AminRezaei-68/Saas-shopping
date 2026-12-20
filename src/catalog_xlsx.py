"""Read the bounded, literal-data subset of the XLSX catalog format."""
import io
import json
import re
import resource
import sys
from pathlib import PurePosixPath
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED, ZIP_STORED

S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
PACKAGE = '{http://schemas.openxmlformats.org/package/2006/relationships}'
CT = '{http://schemas.openxmlformats.org/package/2006/content-types}'
HEADERS = ['slug', 'title', 'description', 'sku', 'variant', 'cash_irr', 'category_slug', 'barcode']
MAX_FILE = 256 * 1024
MAX_XML = 512 * 1024


class Rejected(ValueError):
    pass


def reject(code='xlsx_invalid'):
    raise Rejected(code)


def open_xml(z, name, root):
    with z.open(name) as source:
        data = source.read(MAX_XML + 1)
    if len(data) > MAX_XML or b'\0' in data:
        reject()
    text = data.decode('utf-8-sig')
    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', text, re.IGNORECASE):
        reject()
    node = ET.fromstring(text)
    if node.tag != root:
        reject()
    return node


def cell_text(cell, shared, index):
    if cell.find(S + 'f') is not None:
        return '', 'formula_not_allowed'
    kind = cell.get('t', 'n')
    value = cell.findtext(S + 'v', '')
    if kind == 's':
        if not re.fullmatch(r'[0-9]{1,4}', value) or int(value) >= len(shared):
            reject()
        return shared[int(value)], None
    if kind == 'inlineStr':
        return ''.join(x.text or '' for x in cell.iter(S + 't')), None
    if kind == 'str':
        return value, None
    if kind == 'n' and not value:
        return '', None
    if kind == 'n' and index == 5 and re.fullmatch(r'(?:0|[1-9][0-9]{0,14})', value):
        return value, None
    return '', 'text_cell_required'


def parse(data):
    if len(data) > MAX_FILE or not data.startswith(b'PK\x03\x04'):
        reject()
    with ZipFile(io.BytesIO(data)) as z:
        infos = z.infolist()
        names = {i.filename for i in infos}
        if len(infos) > 128 or len(names) != len(infos) or sum(i.file_size for i in infos) > 2 * 1024 * 1024:
            reject()
        for item in infos:
            path = PurePosixPath(item.filename)
            name = item.filename.lower()
            if (path.is_absolute() or '..' in path.parts or '\\' in name or item.flag_bits & 1 or
                    item.compress_type not in (ZIP_STORED, ZIP_DEFLATED) or item.file_size > MAX_XML or
                    any(x in name for x in ('vbaproject', 'externallinks', 'embeddings', 'activex', 'connections.xml'))):
                reject()
        types = open_xml(z, '[Content_Types].xml', CT + 'Types')
        workbook_type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
        declared = [x.get('ContentType') for x in types if x.tag == CT + 'Override' and x.get('PartName') == '/xl/workbook.xml']
        if not declared:
            declared = [x.get('ContentType') for x in types if x.tag == CT + 'Default' and x.get('Extension') == 'xml']
        if declared != [workbook_type]:
            reject()
        for name in names:
            if name.endswith('.rels'):
                rels = open_xml(z, name, PACKAGE + 'Relationships')
                if any(rel.get('TargetMode', '').lower() == 'external' for rel in rels):
                    reject()
        book = open_xml(z, 'xl/workbook.xml', S + 'workbook')
        sheets = book.findall(S + 'sheets/' + S + 'sheet')
        chosen = next((sh for sh in sheets if sh.get('name') == 'Catalog'), None)
        if chosen is None and len(sheets) == 1:
            chosen = sheets[0]
        if chosen is None or chosen.get('state', 'visible') != 'visible':
            reject()
        rels = open_xml(z, 'xl/_rels/workbook.xml.rels', PACKAGE + 'Relationships')
        targets = [rel.get('Target', '') for rel in rels if rel.get('Id') == chosen.get(R + 'id') and rel.get('Type', '').endswith('/worksheet')]
        if len(targets) != 1 or not re.fullmatch(r'(?:/xl/)?worksheets/sheet[1-9][0-9]*\.xml', targets[0]):
            reject()
        file = targets[0].lstrip('/') if targets[0].startswith('/') else 'xl/' + targets[0]
        strings = []
        if 'xl/sharedStrings.xml' in names:
            raw = open_xml(z, 'xl/sharedStrings.xml', S + 'sst')
            strings = [''.join(t.text or '' for t in x.iter(S + 't')) for x in raw.findall(S + 'si')]
            if len(strings) > 2500:
                reject()
        sheet = open_xml(z, file, S + 'worksheet')
        rows, header, prior = [], None, 0
        for row in sheet.findall(S + 'sheetData/' + S + 'row'):
            line = row.get('r', '')
            if not re.fullmatch(r'[1-9][0-9]{0,5}', line) or int(line) <= prior:
                reject()
            prior = int(line)
            entries, error = {}, None
            for cell in row.findall(S + 'c'):
                address = re.fullmatch(r'([A-H])([1-9][0-9]{0,5})', cell.get('r', ''))
                if address is None:
                    if cell.find(S + 'v') is None and cell.find(S + 'is') is None and cell.find(S + 'f') is None:
                        continue
                    error = error or 'column_count'
                    continue
                index = ord(address[1]) - ord('A')
                if address[2] != line or index in entries:
                    reject()
                value, issue = cell_text(cell, strings, index)
                if len(value) > 4096:
                    issue, value = 'invalid_fields', ''
                entries[index] = value
                error = error or issue
            last = max((i for i, v in entries.items() if v != ''), default=-1)
            if last < 0 and not error:
                continue
            if header is None:
                header = [entries.get(i, '') for i in range(last + 1)]
                if error or header not in (HEADERS, HEADERS[:-1], HEADERS[:-2]):
                    reject('import_header')
                continue
            if last >= len(header):
                error = error or 'column_count'
            rows.append({'line': prior, 'cells': [entries.get(i, '') for i in range(len(header))], 'error': error})
            if len(rows) > 100:
                reject('import_limit')
        if not rows or header is None:
            reject('import_header')
        return {'rows': rows, 'arity': len(header)}


if __name__ == '__main__':
    resource.setrlimit(resource.RLIMIT_CPU, (2, 2))
    resource.setrlimit(resource.RLIMIT_AS, (128 * 1024 * 1024, 128 * 1024 * 1024))
    try:
        result = parse(sys.stdin.buffer.read(MAX_FILE + 1))
    except Rejected as exc:
        result = {'error': str(exc)}
    except (BadZipFile, ET.ParseError, UnicodeError, KeyError, ValueError, OSError, RuntimeError, MemoryError, EOFError):
        result = {'error': 'xlsx_invalid'}
    print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
