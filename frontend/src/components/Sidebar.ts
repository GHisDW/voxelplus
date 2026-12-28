import { getItemDataUrl } from '../assets/items';

export type PageId = 'instances' | 'content' | 'player' | 'shop' | 'arcade' | 'logs' | 'settings';

export interface SidebarEvents {
  onNavigate: (page: PageId) => void;
}

interface NavItem {
  id: PageId;
  label: string;
  itemTextureId: string;
}

/** Primary destination: the instances shelf is the home of the launcher. */
const PRIMARY_ITEM: NavItem = { id: 'instances', label: 'Instances', itemTextureId: 'minecraft:grass_block' };

/** Side features live under one collapsed "Extras" group so they stay out of the way. */
const EXTRAS_ITEMS: NavItem[] = [
  { id: 'player',   label: 'Player',   itemTextureId: 'minecraft:diamond' },
  { id: 'shop',     label: 'Shop',     itemTextureId: 'minecraft:emerald' },
  { id: 'arcade',   label: 'Arcade',   itemTextureId: 'minecraft:cookie' },
  { id: 'logs',     label: 'Logs',     itemTextureId: 'minecraft:command_block' }
];

const SETTINGS_ITEM: NavItem = { id: 'settings', label: 'Settings', itemTextureId: 'minecraft:redstone' };

const EXTRAS_OPEN_KEY = 'voxelplus:nav-extras-open';

export class Sidebar {
  private activePage: PageId = 'instances';
  private events: SidebarEvents;
  private container: HTMLElement;
  private extrasOpen: boolean;

  constructor(events: SidebarEvents) {
    this.events = events;
    this.container = document.createElement('aside');
    this.container.className = 'sidebar';
    this.extrasOpen = readExtrasOpen();
  }

  public render(activePage: PageId): HTMLElement {
    this.activePage = activePage;
    // Open the group automatically when one of its pages is active (for example
    // when a card error link opens the global logs page).
    if (EXTRAS_ITEMS.some(item => item.id === activePage)) {
      this.extrasOpen = true;
    }

    const navButton = (item: NavItem): string => {
      const isActive = this.activePage === item.id;
      const texture = getItemDataUrl(item.itemTextureId);
      return `
        <button class="nav-item ${isActive ? 'active' : ''}" data-page="${item.id}" aria-current="${isActive ? 'page' : 'false'}" title="${item.label}">
          <img src="${texture}" alt="" width="20" height="20" style="width: 20px; height: 20px; image-rendering: pixelated; object-fit: contain; flex-shrink: 0;" />
          <span>${item.label}</span>
        </button>
      `;
    };

    const extrasButtons = EXTRAS_ITEMS.map(navButton).join('');
    const extrasActive = EXTRAS_ITEMS.some(item => item.id === this.activePage);

    this.container.innerHTML = `
      <!-- Brand -->
      <div class="sidebar-brand" style="display: flex; align-items: center; gap: 10px;">
        <img class="sidebar-logo" src="logo.png" alt="Voxel+" />
        <div style="display: flex; flex-direction: column; line-height: 1.05;">
          <span class="sidebar-brand-text">Voxel+</span>
          <span style="font-family: var(--font-mono); font-size: 0.58rem; letter-spacing: 0.16em; color: var(--text-muted);">LAUNCHER</span>
        </div>
      </div>

      <!-- Navigation -->
      <nav style="display: flex; flex-direction: column; gap: 4px; flex: 1;">
        ${navButton(PRIMARY_ITEM)}

        <div class="nav-section">
          <button class="nav-group-toggle" id="nav-extras-toggle" aria-expanded="${this.extrasOpen && extrasActive ? 'true' : String(this.extrasOpen)}">
            <span>▸ Extras</span>
            <span aria-hidden="true">${this.extrasOpen ? '▾' : '▸'}</span>
          </button>
          <div class="nav-group-children" id="nav-extras-children" ${this.extrasOpen ? '' : 'hidden'}>
            ${extrasButtons}
          </div>
        </div>

        <div style="flex: 1;"></div>

        ${navButton(SETTINGS_ITEM)}
      </nav>

      <!-- Bottom Engine Status -->
      <div class="sidebar-status" style="display: flex; align-items: center; gap: 10px;">
        <span class="status-dot" style="background: #6ab84a;"></span>
        <div style="flex: 1; min-width: 0;">
          <div style="font-family: var(--font-mono); font-size: 0.7rem; font-weight: 700; letter-spacing: 0.04em; color: var(--text-primary);">GRADLE ENGINE</div>
          <div style="font-size: 0.68rem; color: var(--text-muted);">Engine Ready</div>
        </div>
      </div>
    `;

    this.container.querySelectorAll('[data-page]').forEach(btn => {
      (btn as HTMLElement).onclick = () => {
        const page = btn.getAttribute('data-page') as PageId;
        this.events.onNavigate(page);
      };
    });

    const toggle = this.container.querySelector('#nav-extras-toggle') as HTMLElement | null;
    const children = this.container.querySelector('#nav-extras-children') as HTMLElement | null;
    if (toggle && children) {
      toggle.onclick = () => {
        this.extrasOpen = !this.extrasOpen;
        children.hidden = !this.extrasOpen;
        writeExtrasOpen(this.extrasOpen);
        const arrow = toggle.querySelector('span[aria-hidden="true"]');
        if (arrow) arrow.textContent = this.extrasOpen ? '▾' : '▸';
        toggle.setAttribute('aria-expanded', String(this.extrasOpen));
      };
    }

    return this.container;
  }
}

function readExtrasOpen(): boolean {
  try {
    return window.localStorage.getItem(EXTRAS_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function writeExtrasOpen(open: boolean): void {
  try {
    window.localStorage.setItem(EXTRAS_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Storage can be unavailable in locked-down profiles; the toggle still works for this session.
  }
}
