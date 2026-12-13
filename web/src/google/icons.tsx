/*
 * Google product marks, drawn inline: no image files and no external requests. Simple shapes in the products' colours.
 */
import type { GoogleLinkKind } from "./links";

interface IconProps {
    size?: number;
}

/** A sheet of paper with a folded corner, the base of the document-like marks. */
function Sheet({ fill, fold }: { fill: string; fold: string }) {
    return (
        <>
            <path d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill={fill} />
            <path d="M14 2v6h6z" fill={fold} />
        </>
    );
}

/** The Drive mark: three coloured faces of a triangle. */
export function GoogleDriveMark({ size = 20 }: IconProps) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <polygon points="8,3 15,3 22,15 15,15" fill="#FFBA00" />
            <polygon points="8,3 1,15 5,21 12,9" fill="#0066DA" />
            <polygon points="5,21 19,21 22,15 8,15" fill="#00AC47" />
        </svg>
    );
}

/** The mark of a Google product or of a Drive file, by the kind of the link. */
export function GoogleProductIcon({ kind, size = 20 }: IconProps & { kind: GoogleLinkKind }) {
    if (kind === "file") return <GoogleDriveMark size={size} />;
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            {kind === "document" && (
                <>
                    <Sheet fill="#4285F4" fold="#A1C2FA" />
                    <path d="M8 13h8M8 16.5h8M8 20h5" stroke="#fff" strokeWidth={1.6} strokeLinecap="round" fill="none" />
                </>
            )}
            {kind === "spreadsheet" && (
                <>
                    <Sheet fill="#0F9D58" fold="#87CEAC" />
                    <path d="M8 11.5h8v7H8zM8 14.5h8M12 11.5v7" stroke="#fff" strokeWidth={1.2} fill="none" />
                </>
            )}
            {kind === "presentation" && (
                <>
                    <Sheet fill="#F4B400" fold="#FBE08A" />
                    <rect x="7.5" y="10" width="9" height="6.5" rx="1" fill="#fff" />
                </>
            )}
            {kind === "form" && (
                <>
                    <Sheet fill="#7248B9" fold="#B9A3E3" />
                    <path d="M8 11.5h8M8 15h8M8 18.5h5" stroke="#fff" strokeWidth={1.6} strokeLinecap="round" fill="none" />
                </>
            )}
        </svg>
    );
}
