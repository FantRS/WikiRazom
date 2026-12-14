import { IdentityButton } from "../components/IdentityButton";
import { useEffect, useRef, useState, type AnimationEvent, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Alert, Button, Center, Loader, Paper, PasswordInput, Stack, Text, TextInput, Title } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";
import { api } from "../api";
import { useAuth } from "../components/AuthContext";
import { BrandMark, BrandWordmark } from "../components/BrandMark";
import { describeError } from "../format";
import { safeNext } from "../safeNext";
import { useSettings } from "../settings/SettingsProvider";

/** The studio is served outside the SPA (/studio/), so going there is a full page load. */
const isStudioPath = (path: string) => path === "/studio" || path.startsWith("/studio/");

/** Keyframes name from styles/admin.css; Chrome runs it on autofilled inputs, which fires onAnimationStart. */
const AUTOFILL_ANIMATION = "wrz-autofill-start";

/** Autofill polish only: once Chrome reports a field as filled, copy its value into state. Submit never relies on it. */
function syncAutofilled(event: AnimationEvent<HTMLInputElement>, setValue: (value: string) => void) {
    if (event.animationName === AUTOFILL_ANIMATION) setValue(event.currentTarget.value);
}

export function LoginPage() {
    const { me, loading, setMe } = useAuth();
    const { settings, refresh } = useSettings();
    const navigate = useNavigate();
    const location = useLocation();
    const nextParam = new URLSearchParams(location.search).get("next");
    const from =
        nextParam !== null ? safeNext(nextParam) : safeNext((location.state as { from?: string } | null)?.from);
    const fromStudio = isStudioPath(from);

    // Signed in already (or just signed in) with a studio destination: load the studio page itself.
    useEffect(() => {
        if (!loading && me && fromStudio) window.location.replace(from);
    }, [loading, me, fromStudio, from]);

    const [setup, setSetup] = useState<boolean | null>(null);
    const [owner, setOwner] = useState("");
    const [ownerError, setOwnerError] = useState<string | null>(null);
    useEffect(() => {
        let active = true;
        api.setupStatus().then(({ available }) => { if (active) setSetup(available); })
            .catch(() => { if (active) setSetup(false); });
        return () => { active = false; };
    }, []);
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [emailError, setEmailError] = useState<string | null>(null);
    const [passwordError, setPasswordError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const ownerRef = useRef<HTMLInputElement>(null);
    const emailRef = useRef<HTMLInputElement>(null);
    const passwordRef = useRef<HTMLInputElement>(null);

    if (!loading && me) return fromStudio ? null : <Navigate to={from} replace />;

    // Браузер має побачити правильний тип пароля ще до автозаповнення форми.
    if (setup === null) return <Center h="100dvh" role="status" aria-label="Відкриваємо вікі"><Loader /></Center>;

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (busy) return;
        // Chrome can autofill saved credentials without firing input events, so React state may still be empty
        // while the fields show values. The form holds what the user sees: read it and sync the values into state.
        const form = new FormData(event.currentTarget);
        const formEmail = form.get("email");
        const formPassword = form.get("password");
        const nextEmail = typeof formEmail === "string" ? formEmail : email;
        const nextPassword = typeof formPassword === "string" ? formPassword : password;
        setEmail(nextEmail);
        setPassword(nextPassword);

        const address = nextEmail.trim();
        const formOwner = form.get("owner");
        const nextOwner = (typeof formOwner === "string" ? formOwner : owner).trim();
        const ownerMissing = setup && nextOwner.length === 0;
        const tooShort = setup && nextPassword.trim().length < 16;
        setOwnerError(ownerMissing ? "Введіть ваше ім’я" : null);
        const emailMissing = address === "";
        const passwordMissing = nextPassword === "";
        setEmailError(emailMissing ? "Введіть email" : null);
        setPasswordError(passwordMissing ? "Введіть пароль" : tooShort ? "Використайте щонайменше 16 символів" : null);
        if (ownerMissing || emailMissing || passwordMissing || tooShort) {
            if (ownerMissing) ownerRef.current?.focus();
            else if (emailMissing) emailRef.current?.focus();
            else passwordRef.current?.focus();
            return;
        }

        setBusy(true);
        setError(null);
        try {
            let newSpace: string | undefined;
            if (setup) {
                const team = await api.setup(address, nextOwner, nextPassword);
                setSetup(false);
                newSpace = "/s/" + team.spaceKey;
            }
            const user = await api.login(address, nextPassword);
            if (newSpace) {
                // Перше відкриття має завантажити простір і стан екскурсії з нової сесії.
                window.location.replace(newSpace);
                return;
            }
            // The session cookie is set now: load the client settings before entering the app.
            await refresh();
            setMe(user);
            if (fromStudio) window.location.replace(from);
            else navigate(from, { replace: true });
        } catch (err) {
            setError(describeError(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="login-shell">
            <main className="login-form-pane">
                <div className="login-brand-head">
                    <BrandMark size={32} />
                    <BrandWordmark name={settings.general.workspaceName} />
                </div>

                <div className="login-form-body">
                    <Paper withBorder radius="lg" p="xl" className="login-card">
                        <Stack gap="lg">
                            <div>
                                <Title order={1} className="login-card-title">
                                    {setup ? "Створіть свою вікі" : "Вхід"}
                                </Title>
                                <Text size="sm" c="var(--app-text-muted)" mt={4}>
                                    {setup ? "Ви станете адміністратором. Дані зберігатимуться на цьому комп’ютері." : "Увійдіть, щоб продовжити роботу з базою знань"}
                                </Text>
                            </div>

                            {/* No native `required`: the browser would block submit before our Mantine errors can show. */}
                            <form onSubmit={submit}>
                                <Stack gap="md">
                                    {error && (
                                        <Alert color="red" variant="light" radius="md" icon={<IconAlertCircle size={18} />}>
                                            {error}
                                        </Alert>
                                    )}
                                    {setup && (
                                        <TextInput
                                            ref={ownerRef}
                                            size="md"
                                            label="Ваше ім’я"
                                            name="owner"
                                            autoComplete="name"
                                            value={owner}
                                            maxLength={160}
                                            error={ownerError}
                                            withAsterisk
                                            onChange={(e) => {
                                                setOwner(e.currentTarget.value);
                                                setOwnerError(null);
                                            }}
                                        />
                                    )}
                                    <TextInput
                                        ref={emailRef}
                                        size="md"
                                        label="Email"
                                        type="email"
                                        name="email"
                                        autoComplete="username"
                                        value={email}
                                        onChange={(event) => {
                                            setEmail(event.currentTarget.value);
                                            setEmailError(null);
                                        }}
                                        onAnimationStart={(event) => syncAutofilled(event, setEmail)}
                                        error={emailError}
                                        withAsterisk
                                        data-autofocus
                                    />
                                    <PasswordInput
                                        ref={passwordRef}
                                        size="md"
                                        label="Пароль"
                                        name="password"
                                        autoComplete={setup ? "new-password" : "current-password"}
                                        description={setup ? "Щонайменше 16 символів. Можна використати довгу фразу." : undefined}
                                        value={password}
                                        onChange={(event) => {
                                            setPassword(event.currentTarget.value);
                                            setPasswordError(null);
                                        }}
                                        onAnimationStart={(event) => syncAutofilled(event, setPassword)}
                                        error={passwordError}
                                        withAsterisk
                                    />
                                    <Button type="submit" fullWidth size="md" mt="xs" loading={busy} disabled={busy}>
                                        {setup ? "Створити вікі" : "Увійти"}
                                    </Button>
                                </Stack>
                            </form>
                            {!setup && <IdentityButton />}
                        </Stack>
                    </Paper>
                </div>
            </main>

            <div className="login-showcase">
                <div className="login-showcase-copy">
                    <p className="login-tagline">{settings.appearance.loginHeadline}</p>
                    <p className="login-lead">{settings.appearance.loginLead}</p>
                </div>
                {settings.appearance.loginShowFeatures && <LoginPreview />}
            </div>
        </div>
    );
}

/** Decorative sketch of the app: a window with a sidebar, an article, a callout and a sparkline. Hidden from assistive tech. */
function LoginPreview() {
    return (
        <div className="login-preview" aria-hidden="true">
            <div className="login-preview-bar">
                <span className="login-preview-dot" />
                <span className="login-preview-dot" />
                <span className="login-preview-dot" />
                <span className="login-preview-search">Пошук</span>
            </div>
            <div className="login-preview-body">
                <div className="login-preview-side">
                    <span className="login-preview-nav is-active">
                        <span className="login-preview-icon is-accent" />
                        Головна
                    </span>
                    <span className="login-preview-nav">
                        <span className="login-preview-icon" />
                        Пропозиції
                    </span>
                    <span className="login-preview-nav">
                        <span className="login-preview-icon" />
                        AI-асистент
                    </span>
                    <span className="login-preview-label">Простори</span>
                    <span className="login-preview-nav">
                        <span className="login-preview-icon" />
                        Інструкції
                    </span>
                    <span className="login-preview-nav">
                        <span className="login-preview-icon" />
                        Команди й проєкти
                    </span>
                </div>
                <div className="login-preview-main">
                    <span className="login-preview-crumb">Інструкції / Онбординг</span>
                    <p className="login-preview-title">Перший тиждень у команді</p>
                    <span className="login-preview-line" style={{ width: "100%" }} />
                    <span className="login-preview-line" style={{ width: "92%" }} />
                    <div className="login-preview-callout">
                        <strong>Перевірте доступи до простору до першого робочого дня.</strong>
                    </div>
                    <span className="login-preview-line" style={{ width: "96%" }} />
                    <span className="login-preview-line" style={{ width: "58%" }} />
                    <div className="login-preview-card">
                        <div className="login-preview-card-head">
                            <span>Перегляди за тиждень</span>
                            <strong>148</strong>
                        </div>
                        <svg className="login-preview-spark" viewBox="0 0 200 56" preserveAspectRatio="none">
                            <polygon points="0,44 20,38 40,40 60,26 80,30 100,18 120,22 140,12 160,16 180,6 200,10 200,56 0,56" />
                            <polyline points="0,44 20,38 40,40 60,26 80,30 100,18 120,22 140,12 160,16 180,6 200,10" />
                        </svg>
                    </div>
                </div>
            </div>
        </div>
    );
}
