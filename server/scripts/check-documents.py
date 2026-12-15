"""Перевірка документів, теми й першого запуску Chrome на тимчасовій вікі."""
import runpy
import tempfile
from zipfile import ZipFile
import secrets
from pathlib import Path
from docx import Document
from pypdf import PdfReader
from playwright.sync_api import expect


def check(browser, url):
    with tempfile.TemporaryDirectory() as path:
        directory = Path(path)
        word = Document()
        word.add_heading("Документація", level=1)
        word.add_paragraph("Інструкція для команди").runs[0].bold = True
        table = word.add_table(rows=2, cols=2)
        for i, row in enumerate([["Дія", "Статус"], ["Вхід", "Успіх"]]):
            for j, value in enumerate(row):
                table.cell(i, j).text = value
        original = directory / "document.docx"
        import base64
        image=directory/"figure.png"
        image.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        word.add_picture(str(image))
        word.save(original)
        ctx = browser.new_context(viewport={"width": 1360, "height": 950}, color_scheme="light")
        page = ctx.new_page()
        page.set_default_timeout(12000)
        page.on("pageerror", lambda exc: print("page error",str(exc)[:160]))
        page.goto(url)
        page.get_by_label("Назва вікі").fill("Тестова вікі")
        page.get_by_label("Перший простір").fill("Посібники")
        page.get_by_label("Ваше ім’я").first.fill("Олена")
        page.locator("[name=email]").fill("test@example.org")
        page.locator("[name=password]").fill(secrets.token_urlsafe(25))
        page.get_by_role("button", name="Створити вікі").click()
        page.wait_for_url("**/s/team")
        page.wait_for_load_state("networkidle")
        skip=page.get_by_text("Пропустити",exact=True).first
        if skip.is_visible():
            skip.click()
        expect(page.locator(".brand-title").first).to_have_text("Тестова вікі")
        page.get_by_role("button",name="Темна тема",exact=True).first.click()
        expect(page.locator("html")).to_have_attribute("data-mantine-color-scheme","dark")
        page.get_by_role("button",name="Мова й вигляд").first.click()
        page.get_by_text("Компактні",exact=True).click()
        page.get_by_role("button",name="Мова й вигляд").first.click()
        page.get_by_text("English · beta",exact=True).click()
        page.reload(wait_until="networkidle")
        expect(page.locator("html")).to_have_attribute("data-density","compact")
        expect(page.locator("html")).to_have_attribute("lang","en")
        expect(page.locator("html")).to_have_attribute("data-mantine-color-scheme","dark")
        extra=ctx.new_page()
        extra.goto(url+"/admin?tab=storage")
        expect(extra.get_by_text("Storage",exact=True).first).to_be_visible()
        expect(extra.get_by_text("Wiki attachments",exact=False).first).to_be_visible()
        extra.goto(url+"/studio/")
        expect(extra.locator("html")).to_have_attribute("lang","en")
        expect(extra.locator("#hSettings")).to_have_attribute("data-tip","Settings")
        expect(extra.locator(".empty-home h2")).to_have_text("No projects yet")
        extra.close()
        print("OK English admin and Studio")
        page.get_by_role("button",name="Language and appearance").first.click()
        page.get_by_text("Українська",exact=True).click()
        print("OK preferences")
        page.get_by_role("button",name="Права доступу",exact=True).first.click()
        page.get_by_placeholder("Знайти людину або агента").click()
        page.get_by_role("option",name="Олена").first.click()
        page.get_by_text("Поточний рівень з урахуванням успадкування",exact=False).first.wait_for()
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        page.get_by_role("button",name="Експорт простору").first.click()
        for kind, label in [("docx","Простір у Word (.docx)"),("zip","Архів статей (.zip)")]:
            with page.expect_download() as result:
                page.get_by_text(label,exact=True).click()
            file=directory/("space."+kind)
            result.value.save_as(file)
            with ZipFile(file) as archive:
                assert archive.testzip() is None
                assert any(n.endswith(".md" if kind=="zip" else "document.xml") for n in archive.namelist())
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        print("OK effective permissions and space export")
        page.get_by_text("Створіть першу інструкцію",exact=True).first.click()
        page.locator(".page-body").first.wait_for()
        page.wait_for_load_state("networkidle")
        expect(page.locator(".page-body").first).to_contain_text("Оберіть")
        def menu(name):
            page.get_by_role("button",name="Ще дії сторінки").click()
            page.wait_for_timeout(350)
            page.get_by_role("menuitem",name=name,exact=True).click()
        menu("Експорт і друк")
        with page.expect_download() as result:
            page.get_by_text("Зберегти у Word (.docx)",exact=True).click()
        dest=directory/"export.docx"
        result.value.save_as(dest)
        assert "Оберіть процес" in " ".join(p.text for p in Document(dest).paragraphs)
        page.keyboard.press("Escape")
        page.wait_for_timeout(350)
        pdf=directory/"wiki.pdf"
        page.pdf(path=str(pdf),format="A4")
        text=" ".join(p.extract_text() for p in PdfReader(pdf).pages)
        assert "Меню користувача" not in text
        assert "Оберіть" in text.replace(" ","").replace("\n","")
        print("OK DOCX and PDF export")
        menu("Вкладення")
        page.locator('input[type=file][multiple]').last.set_input_files([str(original),str(pdf)])
        page.locator('[aria-label*="wiki.pdf"][aria-label^="Переглянути"]').first.click()
        page.locator('canvas[width]').last.wait_for()
        page.keyboard.press("Escape")
        page.wait_for_timeout(350)
        page.locator('[aria-label*="document.docx"][aria-label^="Переглянути"]').first.click()
        expect(page.get_by_role("dialog").last).to_contain_text("Інструкція для команди")
        page.keyboard.press("Escape")
        print("OK multiple attachments and preview")
        for file,expected in [(original,"| Вхід | Успіх |"),(pdf,"Оберіть")]:
            page.get_by_role("button",name="Нова сторінка в корені простору").click()
            dialog=page.get_by_role("dialog").last
            dialog.locator('input[type=file]').first.set_input_files(str(file))
            el=dialog.locator("textarea").first
            el.wait_for()
            assert expected in el.input_value().replace("\n"," ")
            dialog.get_by_text("Скасувати",exact=True).click()
            page.wait_for_timeout(350)
        print("OK DOCX and PDF import")
        blank=ctx.new_page()
        scan=directory/"blank.pdf"
        blank.set_content("<div style='height:180px;background:gray'></div>")
        blank.pdf(path=str(scan),print_background=True)
        blank.set_content("<canvas width=740 height=120></canvas><script>const c=document.querySelector('canvas').getContext('2d');c.font='bold 42px Arial';c.fillText('DOCUMENT PROJECT 2026',20,80)</script>")
        scanned=directory/"scan.pdf"
        blank.pdf(path=str(scanned),print_background=True)
        blank.close()
        page.get_by_role("button",name="Нова сторінка в корені простору").click()
        page.get_by_role("dialog").last.locator("input[type=file]").first.set_input_files(str(scan))
        page.get_by_text("Текст не знайдено",exact=False).first.wait_for()
        print("OK scan without text")
        dialog=page.get_by_role("dialog").last
        dialog.locator("input[type=file]").first.set_input_files(str(scanned))
        expect(dialog.locator("textarea").first).to_have_value(__import__("re").compile(".*PROJECT.*",__import__("re").S),timeout=45000)
        print("OK OCR")
        dialog.locator("input[type=file]").first.set_input_files(str(original))
        expect(dialog.locator("textarea").first).to_have_value(__import__("re").compile(".*wrz-image-.*",__import__("re").S))
        with page.expect_response(lambda r: "/api/pages/" in r.url and r.request.method=="PATCH",timeout=15000) as save:
            dialog.get_by_role("button",name="Створити",exact=True).click()
        assert save.value.ok and "/api/attachments/" in save.value.json()["contentMd"]
        print("OK DOCX embedded PNG")
        ctx.close()


if __name__=="__main__":
    suite=runpy.run_path(str(Path(__file__).with_name("check-browser.py")))
    suite["main"].__globals__["check_team"]=check
    suite["main"]()
