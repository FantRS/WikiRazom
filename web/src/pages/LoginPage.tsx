import { useText } from "../settings/SettingsProvider";
import { QuickPreferences } from "../settings/QuickPreferences";
import { IdentityButton } from "../components/IdentityButton";
import { useEffect, useRef, useState, type AnimationEvent, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Select, Checkbox, SimpleGrid, Alert, Button, Center, Loader, Paper, PasswordInput, Stack, Text, TextInput, Title } from "@mantine/core";
import { IconAlertCircle, IconCheck, IconCircle, IconBook2 } from "@tabler/icons-react";
import { api,systemLabel } from "../api";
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
    const ui=useText();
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

    const [required,setRequired]=useState(false);
    useEffect(()=>{fetch("/api/identity/status",{cache:"no-store"}).then(r=>r.json()).then(r=>setRequired(!!r.required)).catch(()=>{});},[]);
    const [setup, setSetup] = useState<boolean | null>(null);
    const [options,setOptions]=useState<NonNullable<Parameters<typeof api.setup>[3]>>({
        workspaceName:"WikiRazom",spaceName:"Команда",language:"uk",colorScheme:"auto",density:"comfortable",commentsEnabled:true,attachmentsEnabled:true,
    });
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
        setOwnerError(ownerMissing ? ui("Введіть ваше ім’я","Enter your name") : null);
        const emailMissing = address === "";
        const passwordMissing = nextPassword === "";
        setEmailError(emailMissing ? ui("Введіть email","Enter your email") : null);
        setPasswordError(passwordMissing ? ui("Введіть пароль","Enter your password") : tooShort ? ui("Використайте щонайменше 16 символів","Use at least 16 characters") : null);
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
                const team = await api.setup(address, nextOwner, nextPassword, options);
                setSetup(false);
                newSpace = "/s/" + team.spaceKey + "?welcome=1";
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
                    <BrandWordmark name={settings.general.workspaceName} /><div style={{marginLeft:"auto"}}><QuickPreferences/></div>
                </div>

                <div className="login-form-body">
                    <Paper withBorder radius="lg" p={setup?"md":"xl"} className="login-card">
                        <Stack gap="lg">
                            <div>
                                <Title order={1} className="login-card-title">
                                    {setup ? ui("Створіть свою вікі","Create your wiki") : ui("Вхід","Sign in")}
                                </Title>
                                <Text size="sm" c="var(--app-text-muted)" mt={4}>
                                    {setup ? ui("Ви станете адміністратором. Дані зберігатимуться на цьому комп’ютері.","You will be the administrator. Data stays on this computer.") : ui("Увійдіть, щоб продовжити роботу з базою знань","Sign in to your knowledge base")}
                                </Text>
                            </div>

                            {/* No native `required`: the browser would block submit before our Mantine errors can show. */}
                            {!required && <form onSubmit={submit}>
                                <Stack gap="md">
                                    {error && (
                                        <Alert color="red" variant="light" radius="md" icon={<IconAlertCircle size={18} />}>
                                            {error}
                                        </Alert>
                                    )}
                                    {setup && <>
                                        <TextInput required label={ui("Назва вікі","Wiki name")} maxLength={80} value={options.workspaceName} onChange={e=>setOptions({...options,workspaceName:e.currentTarget.value})}/>
                                        <TextInput required label={ui("Перший простір","First space")} maxLength={100} value={options.spaceName} onChange={e=>setOptions({...options,spaceName:e.currentTarget.value})}/>
                                        <details>
                                            <summary style={{cursor:"pointer",fontWeight:600}}>{ui("Налаштування команди","Team preferences")}</summary>
                                            <Stack mt="sm" gap="xs">
                                                <Select label={ui("Мова інтерфейсу","Interface language")} allowDeselect={false} data={[{value:"uk",label:"Українська"},{value:"en",label:"English · beta"}]} value={options.language} onChange={v=>setOptions({...options,language:v==="en"?"en":"uk"})}/>
                                                <SimpleGrid type="container" cols={{base:1,"292px":2}} spacing="xs">
                                                    <Select label={ui("Тема","Theme")} allowDeselect={false} data={[{value:"auto",label:ui("Системна","System")},{value:"light",label:ui("Світла","Light")},{value:"dark",label:ui("Темна","Dark")}]} value={options.colorScheme} onChange={v=>setOptions({...options,colorScheme:v==="dark"||v==="light"?v:"auto"})}/>
                                                    <Select label={ui("Відступи","Spacing")} allowDeselect={false} data={[{value:"comfortable",label:ui("Вільні","Comfortable")},{value:"compact",label:ui("Компактні","Compact")}]} value={options.density} onChange={v=>setOptions({...options,density:v==="compact"?v:"comfortable"})}/>
                                                </SimpleGrid>
                                                <Checkbox label={ui("Дозволити коментарі","Allow comments")} checked={options.commentsEnabled} onChange={e=>setOptions({...options,commentsEnabled:e.currentTarget.checked})}/>
                                                <Checkbox label={ui("Дозволити вкладення","Allow attachments")} checked={options.attachmentsEnabled} onChange={e=>setOptions({...options,attachmentsEnabled:e.currentTarget.checked})}/>
                                            </Stack>
                                        </details>
                                    </>}
                                    {setup && (
                                        <TextInput
                                            ref={ownerRef}
                                            size="md"
                                            label={ui("Ваше ім’я","Your name")}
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
                                    <PasswordInput visibilityToggleButtonProps={{ "aria-label":ui("Показати або приховати пароль","Show or hide password") }}
                                        ref={passwordRef}
                                        size="md"
                                        label={ui("Пароль","Password")}
                                        name="password"
                                        autoComplete={setup ? "new-password" : "current-password"}
                                        description={setup ? ui("Щонайменше 16 символів. Можна використати довгу фразу.","Use at least 16 characters. A long passphrase works well.") : undefined}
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
                                        {setup ? ui("Створити вікі","Create wiki") : ui("Увійти","Sign in")}
                                    </Button>
                                </Stack>
                            </form>}
                            {!setup && <IdentityButton />}
                        </Stack>
                    </Paper>
                </div>
            </main>

            <div className="login-showcase">
                <div className="login-showcase-copy">
                    <p className="login-tagline">{systemLabel(settings.appearance.loginHeadline)}</p>
                    <p className="login-lead">{settings.appearance.loginLead}</p>
                </div>
                {settings.appearance.loginShowFeatures && <LoginPreview />}
            </div>
        </div>
    );
}

/** Приклад короткої інструкції на екрані входу. */
function LoginPreview() {
    const ui=useText();
    return (
        <div className="login-preview" aria-hidden="true">
            <div className="guide-cover" />
            <div className="guide-content">
                <div className="guide-label"><IconBook2 size={17} /> {ui("Команда / Адаптація","Team / Onboarding")}</div>
                <h2>{ui("Перший день у команді","Your first day")}</h2>
                <p>{ui("Почніть із трьох простих кроків. Якщо щось незрозуміло, залиште коментар прямо в інструкції.","Start with three steps. If you have questions, comment directly on the guide.")}</p>
                <div className="guide-step"><IconCheck size={18} /> {ui("Познайомтеся з наставником","Meet your mentor")}</div>
                <div className="guide-step"><IconCheck size={18} /> {ui("Перевірте доступ до робочих файлів","Check access to your files")}</div>
                <div className="guide-step"><IconCircle size={16} /> {ui("Заплануйте першу зустріч із командою","Schedule your first team meeting")}</div>
            </div>
        </div>
    );
}
