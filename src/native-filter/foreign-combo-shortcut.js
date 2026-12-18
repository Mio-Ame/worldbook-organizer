import { _latestSettings, closeAllOpenWorldDropdowns } from './runtime-state.js';

// The quick panel owns the commands. Keep the dropdown observer independent of panel imports.
let openGlobalCombosModal;
let paintCharacterBookToggle;
let toggleCharacterBooks;

export function bindForeignComboActions(actions) {
    ({ openGlobalCombosModal, paintCharacterBookToggle, toggleCharacterBooks } = actions);
}

export function createForeignComboShortcut(dock) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.wboForeignCombo = '';
    button.textContent = '组合';
    button.title = '新建或切换全局世界书组合';
    const character = document.createElement('button');
    character.type = 'button';
    character.dataset.wboForeignCharacter = '';
    const icon = document.createElement('i');
    icon.className = 'fa-solid';
    icon.setAttribute('aria-hidden', 'true');
    character.append(icon);
    character.addEventListener('click', () => {
        closeAllOpenWorldDropdowns();
        toggleCharacterBooks(shown => paintCharacterBookToggle(character, shown));
    });
    let closeCombo;

    const dispose = () => {
        closeCombo?.();
        closeCombo = undefined;
        button.remove();
        character.remove();
    };
    button.addEventListener('click', () => {
        closeAllOpenWorldDropdowns();
        // WHY: The workbench treats pointerdowns outside its own DOM as a request to close.
        closeCombo = openGlobalCombosModal({ mountRoot: dock });
    });

    return {
        sync(visible, comboEnabled, characterEnabled) {
            const nativePanel = visible && [...dock.querySelectorAll('button')].find(
                candidate => /^原生面板\s*[›>]?$/.test(candidate.textContent.trim()) && candidate.title.includes('原生世界书'),
            );
            if (!nativePanel) {
                dispose();
                return;
            }
            if (comboEnabled && nativePanel.nextElementSibling !== button) {
                button.className = nativePanel.className;
                nativePanel.after(button);
            }
            if (characterEnabled) {
                const anchor = comboEnabled ? button : nativePanel;
                if (anchor.nextElementSibling !== character) {
                    character.className = nativePanel.className;
                    anchor.after(character);
                }
                paintCharacterBookToggle(character, Boolean(_latestSettings?.showCharBooks));
            }
        },
        dispose,
    };
}
