import { createTheme, type MantineColorsTuple } from "@mantine/core";

/**
 * Inter Variable (self-hosted via @fontsource-variable/inter, includes Cyrillic) gives the same crisp UI on Windows,
 * macOS and phones. System fonts follow only as a fallback while the font file loads.
 */
const fontFamily =
    "'Inter Variable', 'Segoe UI Variable Text', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, Roboto, 'Helvetica Neue', Arial, sans-serif";
const headingFamily = fontFamily;
const monoFamily = "'JetBrains Mono Variable', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** Brand accent: a calm iris violet-blue, readable on white and on the dark surface. */
const brand: MantineColorsTuple = [
    "#f0f0ff",
    "#e1e0fd",
    "#c2c0f6",
    "#a09df0",
    "#8480ea",
    "#716de6",
    "#5e5ad6",
    "#4d49bf",
    "#423fa8",
    "#363492",
];

/** Neutral grey with a hint of blue; replaces Mantine's warm gray for borders, text and surfaces. */
const gray: MantineColorsTuple = [
    "#f8f9fb",
    "#f1f3f6",
    "#e6e8ee",
    "#d5d9e1",
    "#b4bac6",
    "#8b92a1",
    "#646b7a",
    "#4a5060",
    "#353a47",
    "#1f2330",
];

/** Dark surfaces from text-on-dark (0) to the app background (9). */
const dark: MantineColorsTuple = [
    "#e4e6eb",
    "#b8bcc7",
    "#8c92a0",
    "#5f6575",
    "#3a3f4c",
    "#2a2e39",
    "#1f222b",
    "#181a21",
    "#121419",
    "#0d0f13",
];

const closeButtonProps = { "aria-label": "Закрити" };

export const theme = createTheme({
    colors: { brand, gray, dark },
    primaryColor: "brand",
    primaryShade: { light: 6, dark: 5 },
    defaultRadius: "md",
    cursorType: "pointer",
    fontFamily,
    fontFamilyMonospace: monoFamily,
    fontSmoothing: true,
    fontSizes: { xs: "0.75rem", sm: "0.8125rem", md: "0.875rem", lg: "1rem", xl: "1.125rem" },
    lineHeights: { xs: "1.4", sm: "1.45", md: "1.55", lg: "1.6", xl: "1.6" },
    radius: { xs: "4px", sm: "6px", md: "8px", lg: "12px", xl: "16px" },
    spacing: { xs: "8px", sm: "12px", md: "16px", lg: "24px", xl: "32px" },
    headings: {
        fontFamily: headingFamily,
        fontWeight: "650",
        sizes: {
            h1: { fontSize: "1.875rem", lineHeight: "1.2", fontWeight: "700" },
            h2: { fontSize: "1.375rem", lineHeight: "1.25", fontWeight: "650" },
            h3: { fontSize: "1.0625rem", lineHeight: "1.35", fontWeight: "650" },
            h4: { fontSize: "0.9375rem", lineHeight: "1.4", fontWeight: "650" },
        },
    },
    shadows: {
        xs: "0 1px 2px rgba(16, 24, 40, 0.05)",
        sm: "0 1px 2px rgba(16, 24, 40, 0.06), 0 1px 3px rgba(16, 24, 40, 0.08)",
        md: "0 4px 12px -2px rgba(16, 24, 40, 0.08), 0 2px 4px -2px rgba(16, 24, 40, 0.05)",
        lg: "0 12px 32px -6px rgba(16, 24, 40, 0.16), 0 4px 8px -4px rgba(16, 24, 40, 0.06)",
        xl: "0 24px 56px -12px rgba(16, 24, 40, 0.24)",
    },
    components: {
        Button: { defaultProps: { fw: 550, radius: "md" } },
        ActionIcon: { defaultProps: { variant: "subtle", color: "gray", radius: "md" } },
        Badge: { defaultProps: { fw: 600, radius: "sm", tt: "none" } },
        Paper: { defaultProps: { radius: "lg" } },
        Card: { defaultProps: { radius: "lg" } },
        Tooltip: { defaultProps: { withArrow: true, openDelay: 300, fz: "xs" } },
        Menu: { defaultProps: { shadow: "lg", radius: "md", transitionProps: { transition: "pop", duration: 120 } } },
        Popover: { defaultProps: { shadow: "lg", radius: "md" } },
        TextInput: { defaultProps: { radius: "md" } },
        PasswordInput: { defaultProps: { radius: "md" } },
        Textarea: { defaultProps: { radius: "md" } },
        Select: { defaultProps: { radius: "md", comboboxProps: { shadow: "lg", radius: "md" } } },
        MultiSelect: { defaultProps: { radius: "md", comboboxProps: { shadow: "lg", radius: "md" } } },
        Tabs: { defaultProps: { color: "brand" } },
        Avatar: { defaultProps: { color: "brand" } },
        Modal: {
            defaultProps: {
                closeButtonProps,
                radius: "lg",
                centered: true,
                shadow: "xl",
                overlayProps: { backgroundOpacity: 0.4, blur: 4 },
                transitionProps: { transition: "pop", duration: 160 },
            },
            styles: { title: { fontWeight: 650, fontSize: "1rem" } },
        },
        Drawer: {
            defaultProps: { closeButtonProps, overlayProps: { backgroundOpacity: 0.3, blur: 2 } },
            styles: { title: { fontWeight: 650, fontSize: "1rem" } },
        },
        NavLink: { styles: { label: { fontWeight: 500 } } },
        Kbd: { defaultProps: { size: "xs" } },
    },
});
