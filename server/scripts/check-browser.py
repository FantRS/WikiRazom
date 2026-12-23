"""Перевірка командної роботи в Chrome на окремій тимчасовій базі."""

import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright


SERVER = Path(__file__).resolve().parents[1]
NODE = ["node", "--import", "tsx"]


def check_team(browser, url):
    owner = browser.new_context(viewport={"width": 1400, "height": 880}, locale="uk-UA")
    page = owner.new_page()
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(url)
    page.get_by_label("Ваше ім’я").first.fill("Олена")
    page.locator("[name=email]").fill("owner@example.org")
    page.locator("[name=password]").fill(secrets.token_urlsafe(25))
    page.get_by_role("button", name="Створити вікі").click()
    page.wait_for_url("**/s/team")
    assert not owner.request.get(url + "/api/auth/setup").json()["available"]
    skip = page.get_by_text("Пропустити", exact=True).first
    if skip.is_visible():
        skip.click()
    page.get_by_text("Створіть першу інструкцію", exact=True).first.click()
    page.get_by_role("button", name="Вигляд тексту").click()
    page.get_by_role("button", name="Більший текст").click()
    expect(page.get_by_role("button", name="Скинути розмір тексту")).to_contain_text("112")
    page.get_by_role("button", name="Скинути розмір тексту").click()
    page.keyboard.press("Escape")
    page.get_by_role("button", name="Додати коментар", exact=True).click()
    expect(page.locator(".page-rail textarea:focus")).to_have_count(1)
    page.reload(wait_until="networkidle")
    page.keyboard.press("f")
    expect(page.locator("html")).to_have_attribute("data-focus-mode", "on")
    page.keyboard.press("Escape")
    page.get_by_role("button", name="Редагувати", exact=True).first.click()
    page.locator(".page-edit [contenteditable=true]").first.wait_for()
    for width in (320, 390, 768, 1024):
        page.set_viewport_size({"width": width, "height": 844})
        page.wait_for_timeout(350)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        if width == 390:
            page.get_by_role("button", name="Більше інструментів").click()
            toolbar = page.locator(".editor-toolbar-scroll").first
            expect(toolbar).not_to_have_js_property("scrollLeft", 0)
            assert toolbar.evaluate("el => el.scrollLeft > 0")
            page.get_by_label("Назва сторінки", exact=True).press("Enter")
            assert page.evaluate("document.activeElement.isContentEditable")
    page.set_viewport_size({"width": 1400, "height": 880})
    print("OK — шрифт, фокус, коментарі, адаптивна панель і перехід від назви до тексту")
    title = "Як передати зміну"
    page.get_by_label("Назва сторінки", exact=True).fill(title)
    page.locator(".page-edit [contenteditable=true]").first.click()
    page.keyboard.press("Control+End")
    page.keyboard.press("Enter")
    step = "Наприкінці зміни звірте журнал з колегою."
    page.keyboard.insert_text(step)
    page.evaluate("window.dispatchEvent(new Event('pagehide'))")
    expect(page.get_by_text("Чернетка на пристрої", exact=True)).to_be_visible()
    page.keyboard.press("Control+s")
    page.get_by_role("button", name="Редагувати", exact=True).first.wait_for()
    page.reload(wait_until="networkidle")
    expect(page.get_by_text(step).first).to_be_visible()
    space = owner.request.get(url + "/api/spaces/team").json()
    doc = space["pinnedPageIds"][0]
    api = url + "/api/pages/" + doc
    assert owner.request.get(api).json()["version"] == 2
    print("OK — власник, редактор, збереження та повторне читання")

    def post(context, route, data):
        result = context.request.post(url + "/api/" + route, headers={"Origin": url}, data=data)
        assert result.ok, (route, result.status)
        return result

    reader = browser.new_context(viewport={"width": 390, "height": 844}, locale="uk-UA")
    account = {"email": "reader@example.org", "password": secrets.token_urlsafe(25)}
    member = post(owner, "admin/users", dict(account, name="Олег")).json()
    post(reader, "auth/login", account)
    assert not reader.request.get(url + "/api/spaces").json()
    assert reader.request.get(api).status in (403, 404)
    post(owner, "grants", {
        "principalId": member["id"], "principalType": "user", "resourceType": "space",
        "resourceId": space["id"], "level": "propose",
    })
    mobile = reader.new_page()
    mobile.on("pageerror", lambda exc: errors.append(str(exc)))
    mobile.goto(url + "/p/" + doc, wait_until="networkidle")
    expect(mobile.get_by_text(step).first).to_be_visible()
    assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
    print("OK — доступ до сторінки та читання на екрані 390 px")
    addition = "Залиште підпис у журналі."
    proposal = post(reader, "proposals", {
        "kind": "edit", "pageId": doc, "baseVersion": 2,
        "contentMd": reader.request.get(api).json()["contentMd"] + "\n\n" + addition,
        "rationale": "Додано пропущений крок",
    }).json()
    assert owner.request.get(api).json()["version"] == 2
    post(owner, "proposals/" + proposal["id"] + "/accept", {})
    mobile.reload(wait_until="networkidle")
    expect(mobile.get_by_text(addition).first).to_be_visible()
    assert reader.request.get(api).json()["version"] == 3
    page.reload(wait_until="networkidle")
    user = owner.request.get(url + "/api/auth/me").json()
    page.evaluate("""([key, draft]) => localStorage.setItem(key, JSON.stringify(draft))""",
                  ["wikirazom:editor-draft:" + user["id"] + ":" + doc,
                   {"title": title, "markdown": "Чернетка версії 2", "savedAt": "2026-12-14T12:00:00Z", "baseVersion": 2}])
    page.get_by_role("button", name="Редагувати", exact=True).first.click()
    page.get_by_role("button", name="Відновити", exact=True).click(timeout=6000)
    expect(page.get_by_role("button", name="Зберегти", exact=True)).to_be_disabled()
    page.get_by_text("Переглянути поточну версію", exact=True).click()
    expect(page.locator("details pre").first).to_contain_text(addition)
    assert owner.request.get(api).json()["version"] == 3
    print("OK — стара чернетка не затирає новішу версію")
    page.locator(".page-edit [contenteditable=true]").first.click()
    page.keyboard.press("Control+End")
    page.keyboard.insert_text("Термінова зміна")
    page.evaluate("window.dispatchEvent(new Event('pagehide'))")
    draft_key = page.evaluate("""prefix => Object.keys(localStorage).find(key => key.startsWith(prefix)
        && JSON.parse(localStorage.getItem(key)).markdown.includes("Термінова зміна"))""",
        "wikirazom:editor-draft:" + user["id"] + ":" + doc + ":")
    assert draft_key, "Немає чернетки поточного сеансу редактора"
    draft = page.evaluate("key => JSON.parse(localStorage.getItem(key))", draft_key)
    assert "Термінова зміна" in draft["markdown"] and draft["baseVersion"] == 2
    page.keyboard.insert_text(" Ще одна зміна")
    page.get_by_role("button", name="Скасувати", exact=True).first.click()
    page.get_by_role("button", name="Редагувати", exact=True).first.wait_for()
    draft = page.evaluate("key => JSON.parse(localStorage.getItem(key))", draft_key)
    assert "Ще одна зміна" in draft["markdown"]
    print("OK — чернетка збереглась при виході з редактора до спрацювання таймера")
    # Перевіряємо справжній DOM та мережу на окремій сторінці без чернетки.
    parent = post(owner, "pages", {"spaceId": space["id"], "title": "Посібник", "contentMd": "Зміст"}).json()
    for index in range(13):
        post(owner, "pages", {"spaceId": space["id"], "parentId": parent["id"],
                              "title": "Урок " + str(index + 1) + " " + "я" * 75, "contentMd": "Матеріал"})
    guide = owner.new_page()
    guide.on("pageerror", lambda exc: errors.append(str(exc)))
    requests = []
    tree_url = url + "/api/spaces/" + space["id"] + "/tree"
    guide.on("request", lambda req: requests.append(req.url) if req.url == tree_url else None)
    guide.goto(url + "/p/" + parent["id"], wait_until="networkidle")
    cards = guide.locator(".child-page-card")
    expect(cards).to_have_count(12)
    nav = guide.get_by_role("navigation", name="Сторінки простору", exact=True)
    tree = nav.get_by_role("tree", name="Дерево сторінок", exact=True)
    expect(tree).to_have_count(1)
    row = tree.get_by_role("treeitem", name="Посібник", exact=True)
    expect(row).to_have_attribute("aria-selected", "true")
    expect(row).to_have_attribute("aria-level", "1")
    expect(tree.locator('[role=treeitem][tabindex="0"]')).to_have_count(1)
    row.focus()
    row.press("ArrowRight")
    expect(row).to_have_attribute("aria-expanded", "true")
    expect(tree.get_by_role("group").first).to_be_visible()
    toggle = row.get_by_role("button", name="Підсторінки «Посібник»", exact=True)
    expect(toggle).to_have_attribute("tabindex", "-1")
    expect(toggle).to_have_attribute("aria-expanded", "true")
    row.press("ArrowLeft")
    expect(row).to_have_attribute("aria-expanded", "false")
    expect(toggle).to_have_attribute("aria-expanded", "false")
    row.press("ArrowRight")
    row.press("ArrowDown")
    child = tree.locator('[role=treeitem]:focus')
    expect(child).to_have_attribute("aria-level", "2")
    expect(child).to_have_attribute("aria-setsize", "13")
    expect(child).to_have_attribute("aria-posinset", "1")
    expect(child.get_by_role("link")).to_have_attribute("tabindex", "-1")
    assert len(requests) == 1, requests
    guide.emulate_media(reduced_motion="no-preference")
    assert cards.first.evaluate("el => getComputedStyle(el).animationName") == "child-page-enter"
    guide.emulate_media(reduced_motion="reduce")
    guide.set_viewport_size({"width": 320, "height": 740})
    assert cards.first.evaluate("el => getComputedStyle(el).animationName") == "none"
    more = guide.locator(".child-pages-more")
    more.press("Enter")
    expect(cards).to_have_count(13)
    expect(cards.last).to_be_focused()
    expect(more).to_have_count(0)
    assert guide.evaluate("document.documentElement.scrollWidth <= innerWidth")
    target = cards.last.get_attribute("href")
    cards.last.press("Enter")
    guide.wait_for_url(url + target, wait_until="networkidle")
    expect(cards).to_have_count(0)
    assert len(requests) == 1, requests
    guide.set_viewport_size({"width": 1400, "height": 880})
    guide.route(tree_url, lambda route: route.fulfill(status=503, json={"message": "Unavailable"}), times=1)
    guide.goto(url + "/p/" + parent["id"], wait_until="networkidle")
    expect(cards).to_have_count(0)
    guide.locator(".tree-retry").click()
    expect(cards).to_have_count(12)
    expect(row).to_be_visible()
    assert len(requests) == 3, requests
    guide.get_by_role("button", name="Мова й вигляд", exact=True).click()
    guide.get_by_role("menuitem", name="English · beta", exact=True).click()
    expect(guide.locator("html")).to_have_attribute("lang", "en")
    guide.route(tree_url, lambda route: route.fulfill(status=503, json={"message": "Unavailable"}), times=1)
    guide.reload(wait_until="networkidle")
    expect(guide.locator("html")).to_have_attribute("lang", "en")
    guide.get_by_role("button", name="Retry", exact=True).click()
    expect(guide.locator(".child-pages-more")).to_contain_text("Show more")
    expect(guide.get_by_role("treeitem", name="Посібник", exact=True)).to_be_visible()
    guide.goto(url + "/studio/")
    expect(guide.locator("html")).to_have_attribute("lang", "en")
    expect(guide.get_by_role("button", name="New diagram", exact=True).first).to_be_visible()
    guide.evaluate("() => { localStorage.removeItem('wrz.ui.v1'); localStorage.removeItem('wrz.lang'); }")
    guide.close()
    print("OK — клавіатура, фокус, підсторінки, анімація і один запит дерева")
    assert not errors, errors
    print("OK — погодження та публікація версії 3")


def main():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    url = "http://127.0.0.1:" + port
    with tempfile.TemporaryDirectory(prefix="wikirazom-check-") as temp:
        env = dict(os.environ, HOST="127.0.0.1", PORT=port, PUBLIC_URL=url,
                   WIKIRAZOM_LOCAL_SETUP="1", NODE_ENV="test", DATABASE_URL="",
                   PGLITE_DIR=str(Path(temp) / "pglite"), STUDIO_DATA_DIR=str(Path(temp) / "studio"),
                   ANTHROPIC_API_KEY="", OPENAI_API_KEY="")
        proc = subprocess.Popen(NODE + ["src/index.ts"], cwd=SERVER, env=env,
                                stdout=subprocess.DEVNULL)
        try:
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline and proc.poll() is None:
                try:
                    with urlopen(url + "/api/auth/setup", timeout=2) as response:
                        assert json.load(response)["available"]
                    break
                except OSError:
                    time.sleep(0.3)
            else:
                raise RuntimeError("Тестовий сервер не запустився")
            with sync_playwright() as playwright:
                engine = os.environ.get("WRZ_BROWSER", "chrome")
                if engine == "webkit":
                    browser = playwright.webkit.launch(headless=True)
                elif engine == "chrome":
                    browser = playwright.chromium.launch(channel="chrome", headless=True)
                else:
                    raise ValueError("WRZ_BROWSER має бути chrome або webkit")
                check_team(browser, url)
                browser.close()
        finally:
            if proc.poll() is None:
                if os.name == "nt":
                    subprocess.run(NODE + ["scripts/stop.ts", "--data", temp],
                                   cwd=SERVER, env=env, check=True)
                else:
                    proc.terminate()
            proc.wait(timeout=30)


if __name__ == "__main__":
    main()
