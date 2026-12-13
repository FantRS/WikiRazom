import { useState } from "react";
import { Button } from "@mantine/core";
import { IconMoodSmile, IconPhoto } from "@tabler/icons-react";
import type { PageDto } from "../../api";
import { COVER_LABELS, coverClass, isCoverKey } from "../../covers";
import { CoverPicker } from "./CoverPicker";
import { EmojiPicker } from "./EmojiPicker";

interface PageIconCoverProps {
    page: PageDto;
    canEdit: boolean;
    /** Saves one change. The page shows it at once and takes it back when the server refuses. */
    onSave: (patch: { icon?: string; cover?: string }) => void;
}

/**
 * The page's icon and cover above the title. The cover is a banner in the article column and the icon overlaps its lower
 * edge; without a cover the icon sits above the title. Editors get the actions on hover, focus, or always on touch
 * screens. Readers only see what is set, and nothing at all when a page has neither.
 */
export function PageIconCover({ page, canEdit, onSave }: PageIconCoverProps) {
    const [iconOpen, setIconOpen] = useState(false);
    const [coverOpen, setCoverOpen] = useState(false);
    const icon = page.icon ?? "";
    const cover = isCoverKey(page.cover) ? page.cover : "";
    const hasIcon = icon !== "";
    const hasCover = cover !== "";
    if (!canEdit && !hasIcon && !hasCover) return null;

    const pickIcon = (emoji: string) => {
        setIconOpen(false);
        if (emoji !== icon) onSave({ icon: emoji });
    };
    const pickCover = (key: string) => {
        setCoverOpen(false);
        if (key !== cover) onSave({ cover: key });
    };
    const actionsOpen = iconOpen || coverOpen;

    return (
        <div className={`page-icon-cover${hasCover ? " has-cover" : ""}${hasIcon ? " has-icon" : ""}`}>
            <div className="page-cover-frame">
                {hasCover && <div className={`page-cover ${coverClass(cover)}`} role="img" aria-label={`Обкладинка: ${COVER_LABELS[cover]}`} />}

                <div className="page-icon-slot">
                    {hasIcon &&
                        (canEdit ? (
                            <EmojiPicker
                                opened={iconOpen}
                                onOpenChange={setIconOpen}
                                value={icon}
                                onPick={pickIcon}
                                onRemove={() => pickIcon("")}
                            >
                                <button type="button" className="page-icon" aria-label="Змінити іконку" title="Змінити іконку">
                                    <span aria-hidden>{icon}</span>
                                </button>
                            </EmojiPicker>
                        ) : (
                            <span className="page-icon" aria-hidden>
                                {icon}
                            </span>
                        ))}
                </div>

                {canEdit && (
                    <div className={`page-cover-actions${actionsOpen ? " is-open" : ""}`} role="group" aria-label="Іконка й обкладинка">
                        {!hasIcon && (
                            <EmojiPicker opened={iconOpen} onOpenChange={setIconOpen} value="" onPick={pickIcon}>
                                <Button variant="subtle" color="gray" size="xs" className="cover-action" leftSection={<IconMoodSmile size={14} stroke={1.6} aria-hidden />}>
                                    Додати іконку
                                </Button>
                            </EmojiPicker>
                        )}
                        <CoverPicker opened={coverOpen} onOpenChange={setCoverOpen} value={cover} onPick={pickCover}>
                            <Button variant="subtle" color="gray" size="xs" className="cover-action" leftSection={<IconPhoto size={14} stroke={1.6} aria-hidden />}>
                                {hasCover ? "Змінити обкладинку" : "Додати обкладинку"}
                            </Button>
                        </CoverPicker>
                    </div>
                )}
            </div>
        </div>
    );
}
