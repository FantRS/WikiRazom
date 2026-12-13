/*
 * Dictation button: a microphone icon that becomes a recording pill while the microphone is on. It renders nothing when
 * voice is off or not configured on the server (see dictationReady), so hosts can place it without checking. Ctrl+Shift+Space toggles dictation and Esc cancels
 * it, both while focus is inside the host (the editor, a comment composer or the AI question box). Keyboard focus moves
 * with the control: onto the pill when dictation starts, and back onto the microphone when it ends (see focusTarget.ts).
 */
import { useEffect, useRef } from "react";
import { ActionIcon, Tooltip } from "@mantine/core";
import { IconMicrophone } from "@tabler/icons-react";
import { useSettings } from "../settings/SettingsProvider";
import { MIC_MESSAGES } from "./client";
import { focusTargetAfterPhase, type FocusSpot } from "./focusTarget";
import { dictationReady } from "./status";
import { RecordingIndicator } from "./RecordingIndicator";
import { useDictation } from "./useDictation";
import { useVoiceStatus } from "./useVoiceStatus";
import "../styles/voice.css";

export interface VoiceButtonProps {
    /** Receives the recognized text. `polished` is true when the server cleaned it up as Markdown. */
    onText: (text: string, meta: { polished: boolean }) => void;
    /** What the speech is about, e.g. the page title. */
    context?: string;
    /** Size of the icon button in px: the toolbar uses 30, the AI send button 34. */
    size?: number;
    className?: string;
}

/** The area whose keyboard events drive dictation: the editor, a comment composer, the AI question box. */
const HOST_SELECTOR = ".editor-root, .comment-composer, .ai-panel-composer";
const SHORTCUT = "Ctrl+Shift+Space";
const BROWSER_NOTE = "Розпізнає браузер: звук може надсилатися його сервісу розпізнавання";

export function VoiceButton({ onText, context, size = 30, className }: VoiceButtonProps) {
    const status = useVoiceStatus();
    const { settings } = useSettings();
    const enabled = dictationReady(status);

    const dictation = useDictation({
        provider: status?.provider ?? "openai",
        language: status?.language ?? settings.voice.language,
        maxSeconds: status?.maxSeconds ?? settings.voice.maxSeconds,
        polish: settings.voice.aiPolish,
        context,
        onText,
    });

    const wrapperRef = useRef<HTMLSpanElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const pillRef = useRef<HTMLSpanElement>(null);
    const stopRef = useRef<HTMLButtonElement>(null);
    // Whether keyboard focus is inside the control. Set from focusin and pointerdown, not from blur: a removed element may
    // fire blur with no new target, and that must not clear the flag the focus effect below depends on.
    const focusInsideRef = useRef(false);
    const dictationRef = useRef(dictation);
    useEffect(() => {
        dictationRef.current = dictation;
    });

    useEffect(() => {
        const wrapper = wrapperRef.current;
        if (!enabled || !wrapper) return;
        const host = wrapper.closest<HTMLElement>(HOST_SELECTOR) ?? wrapper.parentElement;
        if (!host) return;

        const onKeyDown = (event: KeyboardEvent) => {
            const current = dictationRef.current;
            if (event.code === "Space" && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
                event.preventDefault();
                current.toggle();
            } else if (event.key === "Escape" && current.phase !== "idle") {
                // Consumed here, so Esc cancels the dictation without also leaving focus mode in the editor. The AI drawer's
                // Esc handler runs earlier, on window; the pill's controls opt out of it (data-mantine-stop-propagation).
                event.preventDefault();
                event.stopPropagation();
                current.cancel();
            }
        };
        host.addEventListener("keydown", onKeyDown);
        return () => host.removeEventListener("keydown", onKeyDown);
    }, [enabled]);

    useEffect(() => {
        const onFocusIn = (event: FocusEvent) => {
            focusInsideRef.current = wrapperRef.current?.contains(event.target as Node) ?? false;
        };
        // A press on the page outside the control gives focus up, so a later phase change does not pull it back.
        const onPointerDown = (event: PointerEvent) => {
            if (!wrapperRef.current?.contains(event.target as Node)) focusInsideRef.current = false;
        };
        document.addEventListener("focusin", onFocusIn);
        document.addEventListener("pointerdown", onPointerDown, true);
        return () => {
            document.removeEventListener("focusin", onFocusIn);
            document.removeEventListener("pointerdown", onPointerDown, true);
        };
    }, []);

    // A phase change removes the element that held focus (the mic button, or the stop button), and the browser then drops
    // focus to the body. This moves it to the control's next element, but only when it was inside the control.
    useEffect(() => {
        if (!enabled) return;
        const current = document.activeElement;
        let spot: FocusSpot = "outside";
        if (!current || current === document.body) spot = "lost";
        else if (current === pillRef.current) spot = "pill";
        else if (wrapperRef.current?.contains(current)) spot = "control";
        const target = focusTargetAfterPhase(dictation.phase, focusInsideRef.current, spot);
        if (target === "trigger") triggerRef.current?.focus();
        else if (target === "stop") stopRef.current?.focus();
        else if (target === "pill") pillRef.current?.focus();
    }, [enabled, dictation.phase]);

    if (!enabled || !status) return null;

    const browser = status.provider === "browser";
    const { phase, elapsed, level, transcript, supported } = dictation;
    const active = phase !== "idle";
    const iconSize = size >= 34 ? 18 : size >= 30 ? 16 : 14;
    const hint = !supported
        ? MIC_MESSAGES.browserUnsupported
        : browser
          ? `Диктувати (${SHORTCUT}). ${BROWSER_NOTE}`
          : `Диктувати (${SHORTCUT})`;

    return (
        <span
            ref={wrapperRef}
            className={["voice-slot", active ? "is-active" : "", className ?? ""].filter(Boolean).join(" ")}
            // A mouse press here keeps focus and the editor's selection where they were.
            onMouseDown={(event) => event.preventDefault()}
        >
            {active ? (
                <RecordingIndicator
                    phase={phase}
                    elapsed={elapsed}
                    limit={status.maxSeconds}
                    level={level}
                    transcript={transcript}
                    browser={browser}
                    onStop={dictation.finish}
                    onCancel={dictation.cancel}
                    pillRef={pillRef}
                    stopRef={stopRef}
                />
            ) : (
                <Tooltip label={hint} multiline w={240} openDelay={300}>
                    <span className="voice-trigger-wrap">
                        <ActionIcon
                            ref={triggerRef}
                            variant="subtle"
                            color="gray"
                            size={size}
                            aria-label="Диктувати"
                            disabled={!supported}
                            onClick={dictation.toggle}
                            className="voice-trigger"
                        >
                            <IconMicrophone size={iconSize} stroke={1.8} />
                        </ActionIcon>
                    </span>
                </Tooltip>
            )}
        </span>
    );
}
