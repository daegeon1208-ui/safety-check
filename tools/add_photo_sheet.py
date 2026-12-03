"""사진대지 시트가 없는 새 달 원본 xlsx에 지난달 양식의 사진대지 시트를 붙인다.
- 서식(글꼴·채우기·테두리·표시형식·셀서식)과 공유 문자열을 새 파일 쪽 번호로 옮겨 붙임
- 인쇄 영역(Print_Area)도 같이 옮김
사용: python3 tools/add_photo_sheet.py 새달원본.xlsx templates/tpl-지난달.xlsx 출력.xlsx [시트이름=사진대지]"""
import re, sys, zipfile, copy
from lxml import etree

dst_src, donor_src, out = sys.argv[1:4]
SHEET = sys.argv[4] if len(sys.argv) > 4 else "사진대지"
NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"
q = lambda t: f"{{{NS}}}{t}"

zd, zn = zipfile.ZipFile(dst_src), zipfile.ZipFile(donor_src)
X = lambda z, n: etree.fromstring(z.read(n))

# 지난달 양식에서 사진대지 시트 경로 찾기
nwb, nrels = X(zn, "xl/workbook.xml"), X(zn, "xl/_rels/workbook.xml.rels")
sh = [s for s in nwb.iter(q("sheet")) if s.get("name") == SHEET][0]
nidx = list(nwb.iter(q("sheet"))).index(sh)
tgt = [r.get("Target") for r in nrels if r.get("Id") == sh.get(f"{{{RNS}}}id")][0]
spath = "xl/" + tgt.lstrip("/").replace("xl/", "")
sheet = X(zn, spath)

# ---- 서식 옮기기
ds, ns_ = X(zd, "xl/styles.xml"), X(zn, "xl/styles.xml")
def coll(root, tag):
    e = root.find(q(tag))
    if e is None:
        e = etree.SubElement(root, q(tag)); e.set("count", "0")
    return e
maps = {}
for tag, child in (("fonts", "font"), ("fills", "fill"), ("borders", "border")):
    dc, nc = coll(ds, tag), coll(ns_, tag)
    base = len(dc.findall(q(child))); m = {}
    for i, e in enumerate(nc.findall(q(child))):
        dc.append(copy.deepcopy(e)); m[i] = base + i
    dc.set("count", str(len(dc.findall(q(child))))); maps[tag] = m
# 사용자 표시형식(164 이상)
dnf, nnf = ds.find(q("numFmts")), ns_.find(q("numFmts"))
nfmap = {}
if nnf is not None:
    if dnf is None:
        dnf = etree.Element(q("numFmts")); ds.insert(0, dnf)
    used = {int(e.get("numFmtId")) for e in dnf.findall(q("numFmt"))}
    nxt = max(used | {163}) + 1
    for e in nnf.findall(q("numFmt")):
        old = int(e.get("numFmtId")); f = copy.deepcopy(e); f.set("numFmtId", str(nxt)); dnf.append(f); nfmap[old] = nxt; nxt += 1
    dnf.set("count", str(len(dnf.findall(q("numFmt")))))
dx, nx = ds.find(q("cellXfs")), ns_.find(q("cellXfs"))
base = len(dx.findall(q("xf"))); xfmap = {}
for i, e in enumerate(nx.findall(q("xf"))):
    f = copy.deepcopy(e)
    for a, t in (("fontId", "fonts"), ("fillId", "fills"), ("borderId", "borders")):
        if f.get(a) is not None: f.set(a, str(maps[t][int(f.get(a))]))
    if f.get("numFmtId") and int(f.get("numFmtId")) in nfmap: f.set("numFmtId", str(nfmap[int(f.get("numFmtId"))]))
    f.set("xfId", "0")
    dx.append(f); xfmap[i] = base + i
dx.set("count", str(len(dx.findall(q("xf")))))

# ---- 공유 문자열
dsst = X(zd, "xl/sharedStrings.xml"); nsst = X(zn, "xl/sharedStrings.xml")
nsis = nsst.findall(q("si")); sbase = len(dsst.findall(q("si"))); smap = {}
for c in sheet.iter(q("c")):
    if c.get("s") is not None: c.set("s", str(xfmap[int(c.get("s"))]))
    if c.get("t") == "s":
        v = c.find(q("v")); old = int(v.text)
        if old not in smap:
            dsst.append(copy.deepcopy(nsis[old])); smap[old] = sbase; sbase += 1
        v.text = str(smap[old])
for tag in ("row", "col"):
    for e in sheet.iter(q(tag)):
        if e.get("s") is not None: e.set("s", str(xfmap[int(e.get("s"))]))
        if e.get("style") is not None: e.set("style", str(xfmap[int(e.get("style"))]))
for p in sheet.iter(q("phoneticPr")):
    if p.get("fontId") is not None: p.set("fontId", str(maps["fonts"][int(p.get("fontId"))]))
for sv in sheet.iter(q("sheetView")):
    sv.attrib.pop("tabSelected", None)
ps = sheet.find(q("pageSetup"))
if ps is not None: ps.attrib.pop(f"{{{RNS}}}id", None)   # 프린터 설정 파일은 안 가져옴
dsst.set("uniqueCount", str(len(dsst.findall(q("si")))))
dsst.set("count", str(int(dsst.get("count", "0")) + len(smap)))

# ---- 통합문서에 시트 등록
dwb, drels = X(zd, "xl/workbook.xml"), X(zd, "xl/_rels/workbook.xml.rels")
sheets = dwb.find(q("sheets")); n = len(sheets)
rid = "rId" + str(max(int(r.get("Id")[3:]) for r in drels) + 1)
newpath = f"worksheets/sheet{n + 1}.xml"
e = etree.SubElement(drels, f"{{{PR}}}Relationship"); e.set("Id", rid)
e.set("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"); e.set("Target", newpath)
s = etree.SubElement(sheets, q("sheet")); s.set("name", SHEET)
s.set("sheetId", str(max(int(x.get("sheetId")) for x in sheets if x is not s) + 1)); s.set(f"{{{RNS}}}id", rid)
for dn in nwb.iter(q("definedName")):
    if dn.get("localSheetId") == str(nidx):
        dns = dwb.find(q("definedNames"))
        if dns is None:
            dns = etree.Element(q("definedNames")); sheets.addnext(dns)
        d2 = copy.deepcopy(dn); d2.set("localSheetId", str(n)); dns.append(d2)

ct = zd.read("[Content_Types].xml").decode()
ct = ct.replace("</Types>", f'<Override PartName="/xl/{newpath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
ser = lambda r: etree.tostring(r, xml_declaration=True, encoding="UTF-8", standalone=True)
rep = {"xl/styles.xml": ser(ds), "xl/sharedStrings.xml": ser(dsst), "xl/workbook.xml": ser(dwb),
       "xl/_rels/workbook.xml.rels": ser(drels), "[Content_Types].xml": ct.encode()}
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zo:
    for it in zd.infolist():
        zo.writestr(it, rep.get(it.filename, zd.read(it.filename)))
    zo.writestr("xl/" + newpath, ser(sheet))
print(out, "← 사진대지 시트 추가")
