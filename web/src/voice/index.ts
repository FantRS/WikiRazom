/*
 * Voice dictation for the wiki: the microphone button used by the editor toolbar, the comment composer and the AI
 * question box, and the helpers that put the recognized text where it belongs.
 */
export { VoiceButton, type VoiceButtonProps } from "./VoiceButton";
export { appendDictation, insertDictatedText } from "./insert";
export { useVoiceStatus } from "./useVoiceStatus";
export { dictationReady } from "./status";
