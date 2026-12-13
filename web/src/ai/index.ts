/*
 * Public surface of the WikiRazom AI UI. Import from "./ai" (or "../ai") rather than from the individual files.
 * Wire-up: wrap the signed-in app in AiPanelProvider; open the drawer with useAiPanel(); mount AiWriteMenu in the editor
 * toolbar; AiProposalReview on the proposal page; AiPaletteAnswer in the command palette's AI mode.
 */
export * from "./client";
export { useAiStatus, type AiStatusState } from "./useAiStatus";
export { SafeMarkdown, type SafeMarkdownProps } from "./SafeMarkdown";
export { AiAnswer, type AiAnswerProps } from "./AiAnswer";
export { AiPanel, AiPanelProvider, useAiPanel, type AiPageRef, type AiPanelContextValue, type AiPanelMode, type AiPanelProps, type AiPanelRequest, type PageQuickAction } from "./AiPanel";
export { AiWriteMenu, type AiWriteMenuProps } from "./AiWriteMenu";
export { AiProposalReview, type AiProposalReviewProps } from "./AiProposalReview";
export { AiPaletteAnswer, type AiPaletteAnswerProps } from "./AiPaletteAnswer";
