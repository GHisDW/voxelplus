import { CreateInstancePayload, InstanceMetadata } from '../../../electron/types';
import { api } from '../services/api';
import { ARTWORK_PRESETS, getArtworkStyle } from '../assets/artworks';
import { getItemDataUrl, getItemDefinition } from '../assets/items';
import { ItemPickerModal } from './ItemPickerModal';
import { NotificationToast } from './NotificationToast';
import { describeIpcError } from '../services/errors';

/**
 * Loader × Minecraft version pairs that the E2E matrix compiled and dry-ran with
 * three real Modrinth mods (see tests/e2e-matrix.test.ts). Versions that the
 * loader supports but the matrix did not cover are marked "Untested".
 */
const VERIFIED_MC_VERSIONS: Record<string, string[]> = {
  fabric: ['26.3', '26.2', '26.1.2', '26.1.1', '1.21.4', '1.21.1', '1.20.6', '1.20.1', '1.19.4', '1.18.2', '1.17.1', '1.16.5', '1.15.2'],
  quilt: ['1.21.4', '1.21.1', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2'],
  forge: ['1.20.4', '1.20.2', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5'],
  neoforge: ['1.21.4', '1.21.3', '1.21.1', '1.21', '1.20.6', '1.20.4']
};

const SUPPORTED_MC_VERSIONS = [
  { ver: '26.3', label: '26.3' },
  { ver: '26.2', label: '26.2' },
  { ver: '26.1.2', label: '26.1.2' },
  { ver: '26.1.1', label: '26.1.1' },
  { ver: '1.21.4', label: '1.21.4' },
  { ver: '1.21.3', label: '1.21.3' },
  { ver: '1.21.1', label: '1.21.1' },
  { ver: '1.21', label: '1.21' },
  { ver: '1.20.6', label: '1.20.6' },
  { ver: '1.20.4', label: '1.20.4' },
  { ver: '1.20.2', label: '1.20.2' },
  { ver: '1.20.1', label: '1.20.1' },
  { ver: '1.19.4', label: '1.19.4' },
  { ver: '1.19.2', label: '1.19.2' },
  { ver: '1.18.2', label: '1.18.2' },
  { ver: '1.17.1', label: '1.17.1' },
  { ver: '1.16.5', label: '1.16.5' },
  { ver: '1.15.2', label: '1.15.2' }
];

const LOADERS: { id: string; label: string }[] = [
  { id: 'fabric', label: 'Fabric' },
  { id: 'quilt', label: 'Quilt' },
  { id: 'forge', label: 'Forge' },
  { id: 'neoforge', label: 'NeoForge' }
];

const SETUP_STEPS = [
  'Write project files and Gradle wrapper',
  'Pick a Java runtime',
  'Download Minecraft and loader dependencies',
  'Instance ready'
];

export class CreateInstanceModal {
  public static async show(): Promise<InstanceMetadata | null> {
    const javaList = await api.scanJava();

    return new Promise((resolve) => {
      let selectedItem = 'minecraft:grass_block';
      let selectedArtwork = ARTWORK_PRESETS[0].id;
      let memoryMb = 4096;
      let isSubmitting = false;
      let unsubscribeLog: (() => void) | null = null;

      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay animate-fade-in';

      const render = () => {
        overlay.innerHTML = `
          <div class="modal-content animate-scale-in" style="max-width: 660px;" id="modal-box">
            <div class="modal-header">
              <h3 class="modal-title">Create Development Instance</h3>
              <button class="btn btn-icon" id="modal-close" aria-label="Close">✕</button>
            </div>

            <div id="form-body">
              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                <div class="form-group">
                  <label class="form-label" for="inst-name">Instance Name</label>
                  <input type="text" class="input-field" id="inst-name" placeholder="My Mod Test" value="My Mod Test" autofocus />
                </div>
                <div class="form-group">
                  <label class="form-label" for="inst-share">Shared Source / Network</label>
                  <input type="text" class="input-field" id="inst-share" placeholder="discord, voxelplus-hub, friend..." value="discord" />
                </div>
              </div>

              <div class="form-group">
                <label class="form-label" for="inst-desc">Instance Description</label>
                <input type="text" class="input-field" id="inst-desc" placeholder="Fabric modded development setup with Sodium & Iris..." value="Modded development setup with custom tools" />
              </div>

              <div class="form-group">
                <label class="form-label">Mod Loader</label>
                <div class="loader-picker" id="inst-loader-picker" role="group" aria-label="Mod loader">
                  ${LOADERS.map(l => `
                    <button type="button" class="loader-pick ${l.id === 'fabric' ? 'selected' : ''}" data-loader="${l.id}" aria-pressed="${l.id === 'fabric'}">${l.label}</button>
                  `).join('')}
                </div>
                <select class="select-field" id="inst-loader" style="display: none;">
                  ${LOADERS.map(l => `<option value="${l.id}">${l.label}</option>`).join('')}
                </select>
              </div>

              <div class="form-group">
                <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 8px;">
                  <label class="form-label">Minecraft Version</label>
                  <span style="font-family: var(--font-mono); font-size: 0.62rem; color: var(--text-muted);">✓ verified = compiled and dry-run with 3 real mods</span>
                </div>
                <div class="version-grid" id="inst-version-grid" role="group" aria-label="Minecraft version"></div>
                <select class="select-field" id="inst-mc-ver" style="display: none;"></select>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                <div class="form-group">
                  <label class="form-label" for="inst-java">Java Runtime</label>
                  <select class="select-field" id="inst-java">
                    <option value="auto" selected>Auto (Best Compatible)</option>
                    ${javaList.map(j => `<option value="${j.id}">${j.name} · ${j.architecture}</option>`).join('')}
                  </select>
                </div>

                <div class="form-group">
                  <label class="form-label" for="inst-mem">Memory Allocation: <span id="mem-label">${memoryMb} MB</span></label>
                  <input type="range" min="1024" max="16384" step="512" value="${memoryMb}" id="inst-mem" style="accent-color: var(--accent-primary); width: 100%; margin-top: 8px;" />
                </div>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 2px;">
                <div class="form-group">
                  <label class="form-label" for="inst-artwork">Instance Artwork</label>
                  <div style="display: flex; gap: 8px; align-items: center;">
                    <div id="artwork-preview" style="
                      width: 54px;
                      height: 38px;
                      background: ${getArtworkStyle(selectedArtwork)};
                      border: 2px solid var(--mc-line);
                      box-shadow: inset 2px 2px 0 rgba(255,255,255,0.1), 2px 2px 0 rgba(0,0,0,0.4);
                      flex-shrink: 0;
                    "></div>
                    <select class="select-field" id="inst-artwork" style="flex: 1;">
                      ${ARTWORK_PRESETS.map(p => `<option value="${p.id}" ${p.id === selectedArtwork ? 'selected' : ''}>${p.name}</option>`).join('')}
                    </select>
                  </div>
                </div>

                <div class="form-group">
                  <label class="form-label">Item Identity</label>
                  <div style="display: flex; gap: 8px; align-items: center;">
                    <button type="button" class="btn btn-secondary" id="btn-pick-item" style="flex: 1; display: flex; justify-content: flex-start; gap: 10px;">
                      <img id="item-preview-img" src="${getItemDataUrl(selectedItem)}" width="24" height="24" style="image-rendering: pixelated;" alt="" />
                      <span id="item-preview-text" style="font-size: 0.86rem; font-weight: 600;">${getItemDefinition(selectedItem).name}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div class="modal-footer">
                <button class="btn btn-secondary" id="btn-cancel">Cancel</button>
                <button class="btn btn-primary" id="btn-create">Create Instance</button>
              </div>
            </div>

            <!-- Setup progress (shown while creating) -->
            <div id="download-progress-body" style="display: none; flex-direction: column; gap: 14px;">
              <div style="padding: 2px 0;">
                <h4 style="font-family: var(--font-mono); font-size: 0.95rem; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-primary); margin-bottom: 4px;">
                  Setting Up Your Instance
                </h4>
                <p style="font-size: 0.82rem; color: var(--text-secondary);" id="dl-status-text">
                  Initializing the selected loader and Gradle workspace…
                </p>
              </div>

              <!-- Block-built progress bar -->
              <div class="progress-shell">
                <div id="dl-progress-bar" class="progress-fill-blocks"></div>
              </div>

              <!-- Step checklist -->
              <ol class="setup-steps" id="dl-steps">
                ${SETUP_STEPS.map((label, i) => `
                  <li class="setup-step ${i === 0 ? 'active' : ''}" data-step="${i}">
                    <span class="step-box">${i === 0 ? '▸' : ''}</span>
                    <span>${label}</span>
                  </li>
                `).join('')}
              </ol>

              <!-- Live setup console log -->
              <div id="dl-console-terminal" class="setup-console" style="
                height: 150px;
                overflow-y: auto;
                padding: 10px 12px;
                font-family: var(--font-mono);
                font-size: 0.74rem;
                color: var(--text-secondary);
                line-height: 1.5;
                user-select: text;
              "></div>
            </div>
          </div>
        `;

        // Range slider
        const memInput = overlay.querySelector('#inst-mem') as HTMLInputElement;
        const memLabel = overlay.querySelector('#mem-label') as HTMLElement;
        memInput.oninput = (e: any) => {
          memoryMb = Number(e.target.value);
          memLabel.textContent = `${memoryMb} MB (${(memoryMb / 1024).toFixed(1)} GB)`;
        };

        // Artwork dropdown
        const artworkSelect = overlay.querySelector('#inst-artwork') as HTMLSelectElement;
        const artworkPreview = overlay.querySelector('#artwork-preview') as HTMLElement;
        artworkSelect.onchange = (e: any) => {
          selectedArtwork = e.target.value;
          artworkPreview.style.background = getArtworkStyle(selectedArtwork);
        };

        // ---- Loader picker + version grid ----
        const mcSelect = overlay.querySelector('#inst-mc-ver') as HTMLSelectElement;
        const loaderSelect = overlay.querySelector('#inst-loader') as HTMLSelectElement;
        const versionGrid = overlay.querySelector('#inst-version-grid') as HTMLElement;
        const loaderButtons = Array.from(overlay.querySelectorAll('.loader-pick')) as HTMLElement[];

        const refreshCompatibleVersions = () => {
          const loader = loaderSelect.value;
          const verified = new Set(VERIFIED_MC_VERSIONS[loader] || []);
          const allowed = SUPPORTED_MC_VERSIONS.filter(v => verified.has(v.ver));
          const previous = mcSelect.value;
          mcSelect.innerHTML = allowed
            .map(v => `<option value="${v.ver}">${v.ver}</option>`)
            .join('');
          if (allowed.some(v => v.ver === previous)) {
            mcSelect.value = previous;
          } else if (allowed.length > 0) {
            mcSelect.value = allowed[0].ver;
          }

          versionGrid.innerHTML = allowed.map(v => `
            <button type="button" class="version-tile ${v.ver === mcSelect.value ? 'selected' : ''}" data-ver="${v.ver}" aria-pressed="${v.ver === mcSelect.value}">
              <span class="v-num">${v.label}</span>
              <span class="v-mark">✓ Verified</span>
            </button>
          `).join('');

          versionGrid.querySelectorAll('.version-tile').forEach(tile => {
            (tile as HTMLElement).onclick = () => {
              const ver = tile.getAttribute('data-ver') as string;
              mcSelect.value = ver;
              versionGrid.querySelectorAll('.version-tile').forEach(t => {
                const on = t === tile;
                t.classList.toggle('selected', on);
                t.setAttribute('aria-pressed', String(on));
              });
            };
          });
        };

        loaderButtons.forEach(btn => {
          btn.onclick = () => {
            const loader = btn.getAttribute('data-loader') as string;
            if (loaderSelect.value === loader) return;
            loaderSelect.value = loader;
            loaderButtons.forEach(b => {
              const on = b === btn;
              b.classList.toggle('selected', on);
              b.setAttribute('aria-pressed', String(on));
            });
            refreshCompatibleVersions();
          };
        });

        // Filter MC versions for the default loader.
        refreshCompatibleVersions();

        // Item picker button
        const itemBtn = overlay.querySelector('#btn-pick-item') as HTMLElement;
        itemBtn.onclick = async () => {
          const picked = await ItemPickerModal.selectItem(selectedItem);
          if (picked) {
            selectedItem = picked;
            (overlay.querySelector('#item-preview-img') as HTMLImageElement).src = getItemDataUrl(selectedItem);
            (overlay.querySelector('#item-preview-text') as HTMLElement).textContent = getItemDefinition(selectedItem).name;
          }
        };

        // Actions
        const close = (result: InstanceMetadata | null) => {
          if (unsubscribeLog) unsubscribeLog();
          overlay.remove();
          resolve(result);
        };

        (overlay.querySelector('#modal-close') as HTMLElement).onclick = () => {
          if (!isSubmitting) close(null);
        };
        (overlay.querySelector('#btn-cancel') as HTMLElement).onclick = () => {
          if (!isSubmitting) close(null);
        };

        const createBtn = overlay.querySelector('#btn-create') as HTMLButtonElement;
        createBtn.onclick = async () => {
          if (isSubmitting) return;
          isSubmitting = true;

          const formBody = overlay.querySelector('#form-body') as HTMLElement;
          const dlBody = overlay.querySelector('#download-progress-body') as HTMLElement;
          const closeBtn = overlay.querySelector('#modal-close') as HTMLElement;
          const statusText = overlay.querySelector('#dl-status-text') as HTMLElement;
          const progressBar = overlay.querySelector('#dl-progress-bar') as HTMLElement;
          const consoleTerminal = overlay.querySelector('#dl-console-terminal') as HTMLElement;
          const stepEls = Array.from(overlay.querySelectorAll('.setup-step')) as HTMLElement[];

          formBody.style.display = 'none';
          closeBtn.style.display = 'none';
          dlBody.style.display = 'flex';

          // Step transitions driven by real backend log lines (see loomGenerator.ts).
          const setStep = (index: number) => {
            stepEls.forEach((el, i) => {
              el.classList.remove('active', 'done', 'failed');
              const box = el.querySelector('.step-box') as HTMLElement;
              if (i < index) {
                el.classList.add('done');
                box.textContent = '✓';
              } else if (i === index) {
                el.classList.add('active');
                box.textContent = '▸';
              } else {
                box.textContent = '';
              }
            });
            progressBar.style.width = `${Math.min(92, 10 + index * 26)}%`;
          };
          const doneStep = (index: number) => {
            stepEls.forEach((el, i) => {
              if (i <= index) {
                el.classList.remove('active', 'failed');
                el.classList.add('done');
                (el.querySelector('.step-box') as HTMLElement).textContent = '✓';
              }
            });
            progressBar.style.width = `${Math.min(96, 34 + index * 26)}%`;
          };
          const failStep = (index: number) => {
            const el = stepEls[index];
            if (!el) return;
            el.classList.remove('active', 'done');
            el.classList.add('failed');
            (el.querySelector('.step-box') as HTMLElement).textContent = '✕';
          };

          let sawDownloadLine = false;
          unsubscribeLog = api.onLog((entry) => {
            const msg = entry.message || '';
            if (/Creating .* workspace for Minecraft/i.test(msg)) {
              setStep(0);
            } else if (/Project files .* Gradle wrapper/i.test(msg)) {
              doneStep(0);
              setStep(1);
            } else if (/Selected Java/i.test(msg)) {
              doneStep(1);
            } else if (/No compatible Java/i.test(msg)) {
              failStep(1);
            } else if (/Pre-downloading Minecraft/i.test(msg)) {
              doneStep(1);
              setStep(2);
              sawDownloadLine = true;
            } else if (/Dependencies downloaded/i.test(msg)) {
              doneStep(2);
              setStep(3);
            } else if (/Dependency download exited with code|Pre-download error/i.test(msg)) {
              failStep(2);
            } else if (!sawDownloadLine && entry.level === 'INFO' && /gradle/i.test(msg)) {
              setStep(2);
            }
            statusText.textContent = msg;

            const div = document.createElement('div');
            div.style.color = entry.level === 'WARN' ? 'var(--warning)' : entry.level === 'ERROR' ? 'var(--danger)' : 'var(--text-secondary)';
            div.textContent = `[${entry.timeString}] ${msg}`;
            consoleTerminal.appendChild(div);
            consoleTerminal.scrollTop = consoleTerminal.scrollHeight;
          });

          const nameInput = overlay.querySelector('#inst-name') as HTMLInputElement;
          const descInput = overlay.querySelector('#inst-desc') as HTMLInputElement;
          const shareInput = overlay.querySelector('#inst-share') as HTMLInputElement;
          const javaSelect = overlay.querySelector('#inst-java') as HTMLSelectElement;

          const loaderSelectFinal = overlay.querySelector('#inst-loader') as HTMLSelectElement;
          const mcSelectFinal = overlay.querySelector('#inst-mc-ver') as HTMLSelectElement;

          if (!loaderSelectFinal || !mcSelectFinal) {
            throw new Error('Failed to find loader or MC version select elements');
          }

          const payload: CreateInstancePayload = {
            name: nameInput.value.trim() || 'My Mod Test',
            description: descInput?.value.trim() || 'Modded development setup with custom tools',
            shareSource: shareInput?.value.trim() || 'discord',
            minecraftVersion: mcSelectFinal.value,
            loaderType: loaderSelectFinal.value as any,
            javaRuntime: javaSelect.value,
            memoryMb,
            artwork: selectedArtwork,
            item: selectedItem
          };

          try {
            const created = await api.createInstance(payload);
            stepEls.forEach(el => {
              el.classList.remove('active', 'failed');
              el.classList.add('done');
              (el.querySelector('.step-box') as HTMLElement).textContent = '✓';
            });
            progressBar.style.width = '100%';
            statusText.textContent = `Instance "${created.name}" created and ready to play.`;
            NotificationToast.show(`Instance "${created.name}" created & pre-built!`, 'success');
            setTimeout(() => close(created), 600);
          } catch (e: any) {
            NotificationToast.show(describeIpcError(e), 'error');
            close(null);
          }
        };
      };

      document.body.appendChild(overlay);
      render();
    });
  }
}
