// Мова потрібна ще до завантаження модулів із підписами та форматами дат.
try {
    if (localStorage.getItem("wrz.lang") === "en") document.documentElement.lang = "en";
} catch { /* За замовчуванням українська. */ }
export {};
