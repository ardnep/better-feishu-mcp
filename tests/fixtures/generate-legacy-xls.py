"""Regenerate synthetic BIFF8 fixture with xlwt==1.3.0 (not a runtime dependency)."""
from pathlib import Path
import xlwt

book = xlwt.Workbook()
sheet = book.add_sheet("Instructions")
sheet.write(0, 0, "操作说明 — café")
sheet.write(1, 1, 42.5)
sheet.write(1, 2, True)
sheet.write(1, 3, 45292, xlwt.easyxf(num_format_str="YYYY-MM-DD"))
sheet.write(2, 0, '=HYPERLINK("https://example.invalid","literal text")')
# xlwt stores no calculated result; the reader must not calculate one.
sheet.write(3, 0, xlwt.Formula("1+1"))
book.add_sheet("Follow-up").write(0, 0, "Second sheet")
book.save(str(Path(__file__).with_name("legacy.xls")))
