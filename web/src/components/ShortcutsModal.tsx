import { Fragment } from "react";
import { Modal } from "@mantine/core";
import { useAiStatus } from "../ai";
import { useAiFeature } from "../settings/SettingsProvider";
import { LEFT_COLUMN, rightColumn, type Shortcut, type ShortcutGroup } from "./shortcutsHelp";

function Keys({ keys, sequence }: { keys: string[]; sequence?: boolean }) {
    return (
        <span className="shortcut-keys">
            {keys.map((key, index) => (
                <Fragment key={`${key}-${index}`}>
                    {index > 0 && <span className="shortcut-joiner">{sequence ? "потім" : "+"}</span>}
                    <kbd className="kbd-hint">{key}</kbd>
                </Fragment>
            ))}
        </span>
    );
}

/** One column of the shortcut rows. The help page reuses it, so both show the same rows in the same markup. */
export function Column({ groups }: { groups: ShortcutGroup[] }) {
    return (
        <div className="shortcuts-column">
            {groups.map((group) => (
                <section key={group.title} className="shortcuts-group">
                    <h3 className="shortcuts-group-title">{group.title}</h3>
                    <ul className="shortcuts-list">
                        {group.items.map((item: Shortcut) => (
                            <li key={item.label} className="shortcuts-item">
                                <span className="shortcuts-label">{item.label}</span>
                                <span className="shortcuts-combos">
                                    <Keys keys={item.keys} sequence={item.sequence} />
                                    {item.alt && (
                                        <>
                                            <span className="shortcuts-or">або</span>
                                            <Keys keys={item.alt} />
                                        </>
                                    )}
                                </span>
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
        </div>
    );
}

interface ShortcutsModalProps {
    opened: boolean;
    onClose: () => void;
}

/** Help overlay for the global keys ("?"). Two columns on desktop, one on phones. */
export function ShortcutsModal({ opened, onClose }: ShortcutsModalProps) {
    // The palette's own gate for Tab (SearchModal: aiEnabled), so the help lists the AI row only when Tab asks the AI.
    const aiStatusOn = useAiStatus().enabled;
    const aiPalette = useAiFeature("featurePalette");
    const aiEnabled = aiStatusOn && aiPalette;
    return (
        <Modal opened={opened} onClose={onClose} title="Клавіатурні скорочення" size={620} centered>
            <div className="shortcuts-grid">
                <Column groups={LEFT_COLUMN} />
                <Column groups={rightColumn(aiEnabled)} />
            </div>
        </Modal>
    );
}
