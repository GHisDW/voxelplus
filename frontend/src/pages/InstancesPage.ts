import { InstanceMetadata } from '../../../electron/types';
import { api } from '../services/api';
import { InstanceCard } from '../components/InstanceCard';
import { InstanceDetails } from '../components/InstanceDetails';
import { HeaderFilters } from '../components/Header';
import { CreateInstanceModal } from '../components/CreateInstanceModal';
import { NotificationToast } from '../components/NotificationToast';
import { getItemDataUrl } from '../assets/items';

export interface InstancesPageEvents {
  onOpenModrinthForInstance: (instance: InstanceMetadata) => void;
  onViewLogs: (instanceId: string) => void;
}

export class InstancesPage {
  private container: HTMLElement;
  private instances: InstanceMetadata[] = [];
  private activeDetailsId: string | null = null;
  private filters: HeaderFilters = { search: '', filter: 'all', sort: 'recent' };
  private events: InstancesPageEvents;
  private unsubscribeStatus: (() => void) | null = null;
  private currentRenderId: number = 0;
  /** Coalesces bursts of process-status events into one re-render. */
  private statusRefreshTimer: number | null = null;
  /** The mounted details view, so its Logs tab can unsubscribe on leave. */
  private activeDetails: InstanceDetails | null = null;

  constructor(events: InstancesPageEvents) {
    this.events = events;
    this.container = document.createElement('div');
    this.container.className = 'page-scroll-area animate-fade-in';
  }

  public setFilters(filters: HeaderFilters): void {
    this.filters = filters;
    this.render();
  }

  public async render(): Promise<HTMLElement> {
    const renderId = ++this.currentRenderId;

    // Subscribe to live status updates
    if (!this.unsubscribeStatus) {
      this.unsubscribeStatus = api.onProcessStatus((e) => {
        const target = this.instances.find(i => i.id === e.instanceId);
        if (!target || target.status === e.status) return;
        target.status = e.status;
        this.scheduleStatusRefresh();
      });
    }

    // If looking at details for a specific instance
    if (this.activeDetailsId) {
      let target: InstanceMetadata | null = null;
      try {
        target = await api.getInstance(this.activeDetailsId);
      } catch (error: any) {
        console.error('Failed to get instance:', error);
        NotificationToast.show(`Failed to load instance: ${error?.message || 'Unknown error'}`, 'error');
      }
      if (renderId !== this.currentRenderId) return this.container;

      if (target) {
        this.activeDetails?.destroy();
        const detailsView = new InstanceDetails(target, {
          onBack: () => {
            this.activeDetails = null;
            this.activeDetailsId = null;
            this.container.scrollTop = 0;
            this.render();
          },
          onOpenModrinthForInstance: (inst) => this.events.onOpenModrinthForInstance(inst),
          onViewLogs: (id) => this.events.onViewLogs(id)
        });
        this.activeDetails = detailsView;
        const detailsEl = await detailsView.render();
        if (renderId !== this.currentRenderId) {
          detailsView.destroy();
          return this.container;
        }

        this.container.innerHTML = '';
        this.container.appendChild(detailsEl);
        this.container.scrollTop = 0;
        return this.container;
      } else {
        this.activeDetailsId = null;
        // Re-render to show the list view
        return this.render();
      }
    }

    let fetchedInstances: InstanceMetadata[] = [];
    try {
      fetchedInstances = await api.listInstances();
    } catch (error: any) {
      console.error('Failed to list instances:', error);
      NotificationToast.show(`Failed to load instances: ${error?.message || 'Unknown error'}`, 'error');
      fetchedInstances = [];
    }
    if (renderId !== this.currentRenderId) return this.container;

    this.instances = fetchedInstances;

    // Apply filtering
    let displayed = [...this.instances];

    if (this.filters.search.trim()) {
      const q = this.filters.search.toLowerCase();
      displayed = displayed.filter(i => i.name.toLowerCase().includes(q) || i.minecraft.version.includes(q));
    }

    if (this.filters.filter === 'favorites') {
      displayed = displayed.filter(i => i.isFavorite);
    } else if (this.filters.filter === 'running') {
      displayed = displayed.filter(i => ['PREPARING', 'STARTING', 'LAUNCHING', 'RUNNING'].includes(i.status));
    } else if (this.filters.filter === 'fabric') {
      displayed = displayed.filter(i => i.loader?.type === 'fabric');
    }

    // Apply sorting
    if (this.filters.sort === 'name') {
      displayed.sort((a, b) => a.name.localeCompare(b.name));
    } else if (this.filters.sort === 'created') {
      displayed.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } else if (this.filters.sort === 'version') {
      displayed.sort((a, b) => b.minecraft.version.localeCompare(a.minecraft.version));
    }

    this.container.innerHTML = '';

    // Home hero: title, one-line pitch, and a few live facts about the shelf.
    const totalMods = this.instances.reduce((sum, i) => sum + (i.modCount || 0), 0);
    const running = this.instances.filter(i => ['PREPARING', 'STARTING', 'LAUNCHING', 'RUNNING'].includes(i.status)).length;
    const hero = document.createElement('div');
    hero.className = 'shelf-hero';
    hero.innerHTML = `
      <div>
        <h2 class="shelf-hero-title"><img src="${getItemDataUrl('minecraft:grass_block')}" alt="" /> Instances</h2>
        <p class="shelf-hero-sub">Pick an instance and press Play. Mods and logs live inside each instance.</p>
      </div>
      <div class="shelf-hero-stats">
        <span class="shelf-stat"><b>${this.instances.length}</b> instances</span>
        <span class="shelf-stat"><b>${totalMods}</b> mods</span>
        <span class="shelf-stat"><b>${running}</b> running</span>
      </div>
    `;
    this.container.appendChild(hero);

    // Empty state
    if (displayed.length === 0) {
      const emptyState = document.createElement('div');
      emptyState.className = 'empty-shelf';
      emptyState.innerHTML = `
        <div style="margin-bottom: 14px;">
          <img src="${getItemDataUrl('minecraft:grass_block')}" alt="" style="width: 64px; height: 64px; image-rendering: pixelated; border: 2px solid var(--mc-line); box-shadow: 3px 3px 0 rgba(0,0,0,0.45);" />
        </div>
        <h3 style="font-family: var(--font-mono); font-size: 1.15rem; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-primary); margin-bottom: 8px;">
          ${this.instances.length === 0 ? 'No Instances Yet' : 'Nothing Matches'}
        </h3>
        <p style="color: var(--text-secondary); font-size: 0.88rem; max-width: 440px; margin-bottom: 20px;">
          ${this.instances.length === 0
            ? 'Create your first Minecraft development instance with a supported loader and Gradle, or import a VPack.'
            : 'No instances matched your active search or filters.'
          }
        </p>
        <button class="btn btn-primary" id="btn-empty-create" style="padding: 12px 26px; font-size: 0.95rem;">
          + CREATE INSTANCE
        </button>
      `;

      (emptyState.querySelector('#btn-empty-create') as HTMLElement).onclick = async () => {
        const created = await CreateInstanceModal.show();
        if (created) {
          this.render();
        }
      };

      this.container.appendChild(emptyState);
      return this.container;
    }

    // Render the shelf: a grid of instance cards with Play as the main action.
    const listWrapper = document.createElement('div');
    listWrapper.className = 'shelf-grid';

    displayed.forEach(instance => {
      const cardEl = InstanceCard.render(instance, {
        onOpenDetails: (id) => {
          this.activeDetailsId = id;
          this.render();
        },
        onRefresh: () => this.render(),
        onViewLogs: (id) => this.events.onViewLogs(id)
      });
      listWrapper.appendChild(cardEl);
    });

    this.container.appendChild(listWrapper);
    return this.container;
  }

  /**
   * Status events can arrive in bursts (Gradle, JVM, downloads). Coalescing them
   * avoids re-listing every instance and rebuilding the whole page for each one.
   */
  private scheduleStatusRefresh(): void {
    if (this.statusRefreshTimer !== null) return;
    this.statusRefreshTimer = window.setTimeout(() => {
      this.statusRefreshTimer = null;
      if (document.hidden) return;
      void this.render();
    }, 200);
  }

  /** Returns to the shelf from an open instance view (used by the sidebar home link). */
  public showShelf(): void {
    this.activeDetails?.destroy();
    this.activeDetails = null;
    this.activeDetailsId = null;
  }

  public destroy(): void {
    this.activeDetails?.destroy();
    this.activeDetails = null;
    if (this.statusRefreshTimer !== null) {
      window.clearTimeout(this.statusRefreshTimer);
      this.statusRefreshTimer = null;
    }
    if (this.unsubscribeStatus) {
      this.unsubscribeStatus();
      this.unsubscribeStatus = null;
    }
  }
}
