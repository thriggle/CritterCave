import './styles.css';

import { audioManager, AudioPrefs } from './audio/audioManager';
import {
  AUTOSAVE_INTERVAL_MS,
  DEFAULT_INTRO_QUICKSTART_POINTS,
  STARTER_CHAMBER_POS,
  TICKS_PER_SECOND_1X,
  TICKS_PER_SECOND_2X,
  WORLD_HEIGHT,
  WORLD_WIDTH
} from './data/constants';
import { getIntroLootPointCost, INTRO_LOOT_CATALOG } from './data/introMap';
import { t } from './data/strings';
import { DevToolkitController, initDevToolkit } from './devtools/studio';
import {
  downloadSaveFile,
  importSave,
  loadAutosave,
  saveAutosave
} from './persistence/saveLoad';
import { CanvasHost, MOBILE_BREAKPOINT_PX } from './render/canvasHost';
import {
  DigInteractionTool,
  hitTestCaveScene,
  renderCaveScene
} from './render/caveRenderer';
import { hitTestIntroNode, renderIntroScene } from './render/introRenderer';
import { hitTestWorldNode, renderWorldScene } from './render/worldRenderer';
import {
  resolveProdigyAwakeningChoice,
  toggleAllCrittersBreeding,
  toggleCaveBreeding,
  toggleCritterBreeding
} from './sim/breeding';
import { stepSimulation } from './sim/engine';
import {
  createTitleGameState,
  generateCritterName,
  renameCritter
} from './sim/factory';
import { Point2D } from './sim/graph';
import { queueEggHaulToNest, toggleEggNestAutoGather } from './sim/incubation';
import {
  beginIntroMove,
  canMoveIntroNode,
  completeIntroToDay1,
  performIntroGrab,
  startBurningVillageIntro,
  startFallenCaveEscapeIntro,
  startQuickStartDay1,
  stepIntroTravel
} from './sim/intro';
import {
  getShamanContemplationCandidates,
  getCaveJobPriority,
  isJobPriorityKey,
  resetCaveJobPriority,
  selectShamanContemplationNotion,
  setCaveAutoForageThreshold,
  setCaveJobPriority,
  toggleCritterJobDuty
} from './sim/jobs';
import {
  assignCritterToTarget,
  cancelClayworksTabletInscription,
  cancelOrDismantleSlot,
  cancelSlotEquipmentCraft,
  collapseChamber,
  collapseTunnel,
  connectExistingChambers,
  equipItemOnCritter,
  installConnectionEnhancement,
  planFreeformChamberDig,
  planPocketChamberDig,
  queueClayworksTabletInscription,
  queueSlotComponentBuild,
  queueSlotEquipmentCraft,
  startExpandChamberToLarge,
  toggleFirePitLit,
  toggleSlotAllowedCategory,
  unequipSlotOnCritter
} from './sim/logistics';
import {
  dispatchRegionalMission,
  dispatchSurfaceForage,
  MISSION_TYPE_META,
  MissionChoiceOutcome,
  recallMission,
  resolveMissionChoice,
  toggleCaveForageCategory,
  toggleShamanForageAutoPilot
} from './sim/missions';
import {
  getRaidParleyOptions,
  ParleyOption,
  parleyWithRaid,
  rallyDefenders
} from './sim/raids';
import {
  cancelActiveIdea,
  dismissShamanNotion,
  promoteNotionToIdea,
  reorderActiveIdea,
  startTabletDecoding
} from './sim/progression';
import { isMentallyGifted } from './sim/stats';
import {
  dismissActiveTutorialPrompt,
  ensureTutorialState,
  setTutorialEnabled,
  stepTutorialMilestones
} from './sim/tutorial';
import {
  ComponentType,
  Critter,
  CritterEquipment,
  EnhancementType,
  ForageCategoryTag,
  GameState,
  IntroLootId,
  ItemCategory,
  JobDuty,
  MissionType,
  SelectableEntityType,
  ALL_COGNITIVE_DOMAINS,
  TutorialPrimaryAction
} from './types/state';
import { patchHtmlContent } from './ui/domPatch';
import { renderBackdropModalHtml } from './ui/eventModal';
import { renderTopLeftHudHtml, renderTopRightHudHtml } from './ui/hud';
import {
  InspectorSheetState,
  renderDigToolBannerHtml,
  renderInspectorHtml
} from './ui/inspector';
import {
  ActiveBottomModal,
  DEFAULT_ROSTER_COLUMN_PREFS,
  DEFAULT_ROSTER_SORT,
  isCognitiveDomain,
  isModalBlockingSimulation,
  isRosterSortColumn,
  MissionBoardSelection,
  renderBottomBarHtml,
  renderSystemModalHtml,
  RosterColumnPrefs,
  RosterRenameState,
  RosterSortState,
  toggleRosterDomainColumn,
  toggleRosterSort,
  transitionModalSpeed
} from './ui/panels';

class CritterCaveApp {
  private state: GameState = createTitleGameState(Date.now() >>> 0);
  private host: CanvasHost;
  private devToolkit: DevToolkitController;

  private digTool: DigInteractionTool = {
    mode: 'none',
    originChamberId: null,
    digSize: 'small'
  };
  private activeModal: ActiveBottomModal = 'none';
  private mindModalPrevSpeed: GameState['speed'] | null = null;
  private selectedLogId: string | null = null;
  private missionBoardSelection: MissionBoardSelection = {
    type: 'gather',
    targetNodeId: 'world_nearby_woods',
    squadIds: []
  };
  private rosterSort: RosterSortState = { ...DEFAULT_ROSTER_SORT };
  private rosterColumns: RosterColumnPrefs = {
    ...DEFAULT_ROSTER_COLUMN_PREFS,
    visibleDomains: [...DEFAULT_ROSTER_COLUMN_PREFS.visibleDomains]
  };
  private rosterRename: RosterRenameState = {
    critterId: null,
    draft: ''
  };
  private rosterPrioritiesOpen = false;
  private pendingFocusRenameInput = false;
  private pendingSyncRenameInputValue = false;
  private quickStartOpen = false;
  private contemplationOpen = false;
  private missionOutcome: MissionChoiceOutcome | null = null;
  private audioPopoverOpen = false;
  private mobileMenuOpen = false;
  private resourcePopoverOpen = false;
  private inspectorSheetState: InspectorSheetState = 'closed';
  private draftSelection: IntroLootId[] = ['grub_spores', 'ember_jar'];
  private lastActionError: string | null = null;
  private pendingCollapseChamberId: string | null = null;
  private lastAutosaveLabel = t('common.notYet');
  private wasCompact = window.innerWidth < MOBILE_BREAKPOINT_PX;
  private sheetDragStartY: number | null = null;
  private suppressNextSheetClick = false;

  private accumulatorSec = 0;
  private lastFrameMs = performance.now();
  private lastAutosaveMs = performance.now();
  private isPointerDownInUi = false;
  private pendingDeferredSync = false;

  // Cached HTML strings so DOM updates only happen when content actually changes
  private htmlCache: Record<string, string> = {};

  private elTopLeft = document.getElementById('hud-top-left')!;
  private elTopRight = document.getElementById('hud-top-right')!;
  private elDigBanner = document.getElementById('dig-tool-banner')!;
  private elInspector = document.getElementById('inspector-drawer')!;
  private elBottomBar = document.getElementById('hud-bottom-bar')!;
  private elSystemModal = document.getElementById('system-panel-modal')!;
  private elBackdrop = document.getElementById('event-modal-backdrop')!;
  private fileInput: HTMLInputElement;

  constructor() {
    const canvas = document.getElementById('world-canvas') as HTMLCanvasElement;
    this.host = new CanvasHost(canvas, {
      onWorldClick: (worldPos, _screenPos, pointerType) =>
        this.handleCanvasClick(worldPos, pointerType),
      onWorldHover: () => {},
      onRightClick: () => {
        this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        this.syncDom(true);
      }
    });
    this.wasCompact = this.isCompactViewport();

    this.devToolkit = initDevToolkit({
      getState: () => this.state,
      setState: (next: GameState) => {
        this.state = next;
        audioManager.resetDeltas(this.state);
        this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        this.pendingCollapseChamberId = null;
        this.missionOutcome = null;
        this.syncDom(true);
      },
      notifyStateChanged: () => {
        this.syncDom(true);
      }
    });

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = '.json,application/json';
    this.fileInput.style.display = 'none';
    document.body.appendChild(this.fileInput);

    this.fileInput.addEventListener('change', () => this.handleFileImport());
    this.bindAudioLifecycle();
    this.bindUiDelegation();
    audioManager.resetDeltas(this.state);
    this.syncDom(true);
    requestAnimationFrame(this.loop);
  }

  private bindAudioLifecycle(): void {
    window.addEventListener('pointerdown', () => audioManager.unlock(), { once: true });
    window.addEventListener('keydown', () => audioManager.unlock(), { once: true });
    document.addEventListener('visibilitychange', () => {
      audioManager.setTabHidden(document.hidden);
    });
  }

  private bindUiDelegation(): void {
    const overlay = document.getElementById('ui-overlay')!;

    overlay.addEventListener('pointerdown', (e) => {
      this.isPointerDownInUi = true;
      const bar = (e.target as HTMLElement | null)?.closest('.inspector-sheet-bar');
      if (bar && !(e.target as HTMLElement | null)?.closest('[data-action="close-inspector"]')) {
        this.sheetDragStartY = e.clientY;
        this.suppressNextSheetClick = false;
      }
    });
    const releasePointerInUi = (e?: Event): void => {
      if (this.sheetDragStartY !== null && e && 'clientY' in e) {
        const dy = (e as PointerEvent).clientY - this.sheetDragStartY;
        this.sheetDragStartY = null;
        if (Math.abs(dy) >= 28) {
          this.suppressNextSheetClick = true;
          if (dy < 0) {
            this.inspectorSheetState = 'expanded';
          } else if (this.inspectorSheetState === 'expanded') {
            this.inspectorSheetState = 'peek';
          } else {
            this.inspectorSheetState = 'closed';
          }
          this.syncDom(true);
          window.setTimeout(() => {
            this.suppressNextSheetClick = false;
          }, 0);
        }
      } else if (e?.type === 'pointercancel' || e?.type === 'blur') {
        this.sheetDragStartY = null;
      }

      if (!this.isPointerDownInUi) return;
      this.isPointerDownInUi = false;
      this.pendingDeferredSync = true;
      // Wait past the current input task so the browser can finish dispatching
      // `click` on the intact target before any deferred HUD/inspector update.
      window.setTimeout(() => {
        if (!this.isPointerDownInUi && this.pendingDeferredSync) {
          this.pendingDeferredSync = false;
          this.syncDom(false);
        }
      }, 0);
    };
    window.addEventListener('pointerup', releasePointerInUi);
    window.addEventListener('pointercancel', releasePointerInUi);
    window.addEventListener('blur', releasePointerInUi);

    window.addEventListener('resize', () => {
      const compactNow = this.isCompactViewport();
      if (compactNow !== this.wasCompact) {
        this.wasCompact = compactNow;
        this.mobileMenuOpen = false;
        this.resourcePopoverOpen = false;
        this.audioPopoverOpen = false;
        this.syncDom(true);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'F9') {
        if (!e.defaultPrevented) {
          e.preventDefault();
          this.devToolkit.toggle();
        }
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      const isEditableTarget = Boolean(
        targetEl &&
          (targetEl.tagName === 'INPUT' ||
            targetEl.tagName === 'TEXTAREA' ||
            targetEl.tagName === 'SELECT' ||
            targetEl.isContentEditable)
      );
      if (isEditableTarget) return;

      if (e.key === 'Escape') {
        if (this.devToolkit.isOpen()) {
          this.devToolkit.close();
          return;
        }
        if (this.audioPopoverOpen) {
          this.audioPopoverOpen = false;
        } else if (this.mobileMenuOpen) {
          this.mobileMenuOpen = false;
        } else if (this.resourcePopoverOpen) {
          this.resourcePopoverOpen = false;
        } else if (this.digTool.mode !== 'none') {
          this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        } else if (this.pendingCollapseChamberId !== null) {
          this.pendingCollapseChamberId = null;
        } else if (this.missionOutcome !== null) {
          this.missionOutcome = null;
        } else if (this.state.tutorial?.activePrompt) {
          dismissActiveTutorialPrompt(this.state);
        } else if (this.contemplationOpen) {
          this.contemplationOpen = false;
        } else if (this.activeModal !== 'none') {
          this.setActiveModal('none');
        } else if (this.isCompactViewport() && this.inspectorSheetState !== 'closed') {
          this.inspectorSheetState = 'closed';
        }
        this.syncDom(true);
      } else if (e.key === ' ' && this.state.phase === 'playing') {
        e.preventDefault();
        this.state.speed = this.state.speed === 0 ? 1 : 0;
        this.syncDom(true);
      }
    });

    overlay.addEventListener('contextmenu', (e) => {
      const target = (e.target as HTMLElement).closest(
        '[data-action="toggle-audio-mute"]'
      ) as HTMLElement | null;
      if (!target) return;
      e.preventDefault();
      audioManager.unlock();
      this.audioPopoverOpen = !this.audioPopoverOpen;
      this.syncDom(true);
    });

    overlay.addEventListener('keydown', (e) => {
      const input = e.target as HTMLInputElement | null;
      if (!input || input.id !== 'roster-rename-input') return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const critterId = input.dataset.critterId ?? this.rosterRename.critterId;
        this.lastActionError = null;
        if (critterId) {
          this.rosterRename.draft = input.value;
          const res = renameCritter(this.state, critterId, input.value);
          if (!res.ok) {
            this.lastActionError = res.error;
            this.pendingFocusRenameInput = true;
          } else {
            this.rosterRename = { critterId: null, draft: '' };
            if (res.changed) {
              audioManager.playUiTap();
              this.triggerAutosave();
            }
          }
        }
        this.syncDom(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.rosterRename = { critterId: null, draft: '' };
        this.lastActionError = null;
        this.syncDom(true);
      }
    });

    overlay.addEventListener('input', (e) => {
      const input = e.target as HTMLInputElement | null;
      if (!input) return;
      if (input.id === 'roster-rename-input') {
        this.rosterRename.draft = input.value;
        return;
      }
      if (input.dataset.jobPrioritySlider || input.dataset.jobPriorityInput) {
        const rawKey = input.dataset.jobPrioritySlider ?? input.dataset.jobPriorityInput;
        if (!isJobPriorityKey(rawKey)) return;
        const trimmed = input.value.trim();
        if (trimmed === '') return;
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) return;
        const res = setCaveJobPriority(this.state, rawKey, parsed);
        if (!res.ok) return;
        const valText = String(res.value);
        const badgeEl = overlay.querySelector(`[data-job-priority-val="${rawKey}"]`);
        if (badgeEl) badgeEl.textContent = valText;
        const sliderEl = overlay.querySelector(
          `[data-job-priority-slider="${rawKey}"]`
        ) as HTMLInputElement | null;
        if (sliderEl && sliderEl !== input) sliderEl.value = valText;
        const numEl = overlay.querySelector(
          `[data-job-priority-input="${rawKey}"]`
        ) as HTMLInputElement | null;
        if (numEl && numEl !== input) numEl.value = valText;
        return;
      }
      if (!input.dataset.audioSlider) return;
      const key = input.dataset.audioSlider as keyof Pick<
        AudioPrefs,
        'masterVolume' | 'musicVolume' | 'ambientVolume'
      >;
      const pct = Math.max(0, Math.min(100, Number(input.value) || 0));
      audioManager.unlock();
      audioManager.setPrefs({ [key]: pct / 100 });
      const label = overlay.querySelector(`[data-audio-val="${key}"]`);
      if (label) {
        label.textContent = `${Math.round(pct)}%`;
      }
      const muteBtn = overlay.querySelector('[data-action="toggle-audio-mute"]');
      if (muteBtn) {
        const prefs = audioManager.getPrefs();
        const effectiveMuted = prefs.muted || prefs.masterVolume <= 0.001;
        const inMobileMenu = Boolean(muteBtn.closest('.mobile-menu-popover'));
        muteBtn.textContent = inMobileMenu
          ? effectiveMuted
            ? t('hud.audio.mutedLabel')
            : t('hud.audio.soundOnLabel')
          : effectiveMuted
            ? '🔇'
            : '🔊';
        muteBtn.classList.toggle('btn-active', effectiveMuted);
      }
    });

    overlay.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement | null;
      if (!input) return;
      const rawKey = input.dataset.jobPrioritySlider ?? input.dataset.jobPriorityInput;
      if (!rawKey || !isJobPriorityKey(rawKey)) return;
      const trimmed = input.value.trim();
      if (trimmed !== '') {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          const res = setCaveJobPriority(this.state, rawKey, parsed);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else {
            this.lastActionError = null;
            this.triggerAutosave();
          }
        }
      }
      this.syncDom(true);
    });

    window.addEventListener('pointerdown', (e) => {
      if (!this.audioPopoverOpen && !this.mobileMenuOpen && !this.resourcePopoverOpen) return;
      const targetEl = e.target as HTMLElement | null;
      let changed = false;
      if (this.audioPopoverOpen && !targetEl?.closest('.audio-control-group')) {
        this.audioPopoverOpen = false;
        changed = true;
      }
      if (this.mobileMenuOpen && !targetEl?.closest('.mobile-menu-group')) {
        this.mobileMenuOpen = false;
        changed = true;
      }
      if (this.resourcePopoverOpen && !targetEl?.closest('#hud-top-left')) {
        this.resourcePopoverOpen = false;
        changed = true;
      }
      if (changed) {
        this.syncDom(true);
      }
    });

    overlay.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
      if (!target) return;
      const action = target.dataset.action;
      if (!action) return;

      this.lastActionError = null;
      this.dispatchUiAction(action, target.dataset);
      this.syncDom(true);
    });
  }

  private dispatchUiAction(action: string, data: DOMStringMap): void {
    switch (action) {
      case 'toggle-audio-mute': {
        audioManager.toggleMute();
        break;
      }
      case 'toggle-audio-popover': {
        audioManager.unlock();
        this.audioPopoverOpen = !this.audioPopoverOpen;
        break;
      }
      case 'toggle-mobile-menu': {
        this.mobileMenuOpen = !this.mobileMenuOpen;
        if (this.mobileMenuOpen) {
          this.resourcePopoverOpen = false;
        }
        break;
      }
      case 'toggle-resource-popover': {
        this.resourcePopoverOpen = !this.resourcePopoverOpen;
        if (this.resourcePopoverOpen) {
          this.mobileMenuOpen = false;
        }
        break;
      }
      case 'toggle-inspector-sheet': {
        if (this.suppressNextSheetClick) {
          this.suppressNextSheetClick = false;
          break;
        }
        this.inspectorSheetState =
          this.inspectorSheetState === 'expanded' ? 'peek' : 'expanded';
        break;
      }
      case 'close-inspector': {
        this.inspectorSheetState = 'closed';
        break;
      }
      case 'toggle-devtools': {
        this.mobileMenuOpen = false;
        this.devToolkit.toggle();
        break;
      }
      case 'start-intro': {
        this.state = startBurningVillageIntro(this.state);
        audioManager.resetDeltas(this.state);
        audioManager.playUiTap();
        this.missionOutcome = null;
        this.mobileMenuOpen = false;
        this.resourcePopoverOpen = false;
        this.inspectorSheetState = 'closed';
        this.fitCameraForCurrentScene(true);
        break;
      }
      case 'open-quickstart': {
        this.quickStartOpen = true;
        audioManager.playUiTap();
        break;
      }
      case 'close-quickstart': {
        this.quickStartOpen = false;
        break;
      }
      case 'toggle-draft-item': {
        const id = data.lootId as IntroLootId;
        if (!id) break;
        if (this.draftSelection.includes(id)) {
          this.draftSelection = this.draftSelection.filter((x) => x !== id);
        } else {
          const currentPoints = this.draftSelection.reduce(
            (s, x) => s + getIntroLootPointCost(INTRO_LOOT_CATALOG[x]),
            0
          );
          if (
            currentPoints + getIntroLootPointCost(INTRO_LOOT_CATALOG[id]) <=
            DEFAULT_INTRO_QUICKSTART_POINTS
          ) {
            this.draftSelection = [...this.draftSelection, id];
          }
        }
        break;
      }
      case 'confirm-quickstart': {
        const res = startQuickStartDay1(this.state, this.draftSelection);
        if (res.ok) {
          this.state = res.state;
          audioManager.resetDeltas(this.state);
          audioManager.playUiTap();
          this.quickStartOpen = false;
          this.missionOutcome = null;
          this.inspectorSheetState = 'closed';
          this.fitCameraForCurrentScene(true);
          this.triggerAutosave();
        } else {
          this.lastActionError = res.error;
        }
        break;
      }
      case 'resume-autosave': {
        const res = loadAutosave();
        if (res.ok) {
          this.state = res.saveFile.state;
          audioManager.resetDeltas(this.state);
          audioManager.playUiTap();
          this.missionOutcome = null;
          this.inspectorSheetState = 'closed';
          this.fitCameraForCurrentScene(true);
        } else {
          alert(t('main.alert.autosaveFailed', { error: res.error }));
        }
        break;
      }
      case 'fallen-cave-escape': {
        this.state = startFallenCaveEscapeIntro(this.state);
        audioManager.resetDeltas(this.state);
        audioManager.playUiTap();
        this.missionOutcome = null;
        this.inspectorSheetState = 'closed';
        this.fitCameraForCurrentScene(true);
        break;
      }
      case 'return-title': {
        this.state = createTitleGameState(Date.now() >>> 0);
        audioManager.resetDeltas(this.state);
        this.quickStartOpen = false;
        this.contemplationOpen = false;
        this.missionOutcome = null;
        this.activeModal = 'none';
        this.mindModalPrevSpeed = null;
        this.audioPopoverOpen = false;
        this.mobileMenuOpen = false;
        this.resourcePopoverOpen = false;
        this.inspectorSheetState = 'closed';
        this.pendingCollapseChamberId = null;
        this.rosterRename = { critterId: null, draft: '' };
        break;
      }
      case 'intro-move': {
        if (data.nodeId) {
          const prevPhase = this.state.phase;
          this.state = beginIntroMove(this.state, data.nodeId);
          audioManager.playUiTap();
          if (prevPhase === 'intro' && this.state.phase === 'playing') {
            audioManager.resetDeltas(this.state);
            this.inspectorSheetState = 'closed';
            this.fitCameraForCurrentScene(true);
            this.triggerAutosave();
          }
        }
        break;
      }
      case 'intro-grab': {
        const prevPhase = this.state.phase;
        this.state = performIntroGrab(this.state);
        audioManager.playUiTap();
        if (prevPhase === 'intro' && this.state.phase === 'playing') {
          audioManager.resetDeltas(this.state);
          this.inspectorSheetState = 'closed';
          this.fitCameraForCurrentScene(true);
          this.triggerAutosave();
        }
        break;
      }
      case 'intro-emergency-exit': {
        this.state = completeIntroToDay1(this.state, true);
        audioManager.resetDeltas(this.state);
        audioManager.playUiTap();
        this.mobileMenuOpen = false;
        this.resourcePopoverOpen = false;
        this.inspectorSheetState = 'closed';
        this.fitCameraForCurrentScene(true);
        this.triggerAutosave();
        break;
      }
      case 'set-speed': {
        const spd = Number(data.speed);
        if (spd === 0 || spd === 1 || spd === 2) {
          this.state.speed = spd;
          audioManager.playUiTap();
        }
        break;
      }
      case 'toggle-view': {
        this.state.activeView = this.state.activeView === 'cave' ? 'world' : 'cave';
        this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        this.pendingCollapseChamberId = null;
        this.inspectorSheetState = 'closed';
        audioManager.playUiTap();
        break;
      }
      case 'fit-camera': {
        this.fitCameraForCurrentScene(this.state.activeView === 'cave');
        break;
      }
      case 'export-save': {
        this.mobileMenuOpen = false;
        downloadSaveFile(this.state);
        break;
      }
      case 'import-save': {
        this.mobileMenuOpen = false;
        this.fileInput.value = '';
        this.fileInput.click();
        break;
      }
      case 'toggle-modal': {
        const targetModal = (data.modal ?? 'none') as ActiveBottomModal;
        this.setActiveModal(this.activeModal === targetModal ? 'none' : targetModal);
        this.mobileMenuOpen = false;
        this.resourcePopoverOpen = false;
        break;
      }
      case 'open-latest-log': {
        this.setActiveModal('log');
        this.selectedLogId = data.logId ?? this.state.eventLog[0]?.id ?? null;
        break;
      }
      case 'select-log-entry': {
        if (data.logId) {
          this.selectedLogId = this.selectedLogId === data.logId ? null : data.logId;
        }
        break;
      }
      case 'focus-log-entity': {
        const eType = data.entityType as SelectableEntityType | undefined;
        const eId = data.entityId;
        if (eType && eId) {
          this.state.activeView = eType === 'worldNode' ? 'world' : 'cave';
          this.state.selectedEntity = { type: eType, id: eId };
          this.inspectorSheetState = 'peek';
          this.pendingCollapseChamberId = null;
          this.setActiveModal('none');
          this.selectedLogId = null;
        }
        break;
      }
      case 'ponder-notion': {
        if (data.notionId && data.shamanId) {
          const res = promoteNotionToIdea(this.state, data.shamanId, data.notionId);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'cancel-active-idea': {
        if (data.ideaId) {
          const res = cancelActiveIdea(this.state, data.ideaId);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'move-idea-up': {
        if (data.ideaId) {
          const res = reorderActiveIdea(this.state, data.ideaId, 'up');
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'move-idea-down': {
        if (data.ideaId) {
          const res = reorderActiveIdea(this.state, data.ideaId, 'down');
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'dismiss-notion': {
        if (data.notionId && data.shamanId) {
          const res = dismissShamanNotion(this.state, data.shamanId, data.notionId);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else if (
            this.contemplationOpen &&
            !getShamanContemplationCandidates(this.state, 3)
          ) {
            this.contemplationOpen = false;
          }
        }
        break;
      }
      case 'open-shaman-contemplation': {
        this.resourcePopoverOpen = false;
        this.contemplationOpen = true;
        break;
      }
      case 'close-shaman-contemplation': {
        this.contemplationOpen = false;
        break;
      }
      case 'open-mind-from-contemplation': {
        this.contemplationOpen = false;
        this.setActiveModal('mind');
        break;
      }
      case 'pick-contemplated-notion': {
        if (data.notionId) {
          const res = selectShamanContemplationNotion(this.state, data.notionId);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else {
            this.contemplationOpen = false;
          }
        }
        break;
      }
      case 'toggle-critter-duty': {
        if (data.critterId && data.duty) {
          toggleCritterJobDuty(this.state, data.critterId, data.duty as JobDuty);
        }
        break;
      }
      case 'set-autoforage-threshold': {
        if (data.thresholdDays !== undefined) {
          setCaveAutoForageThreshold(this.state, Number(data.thresholdDays));
        }
        break;
      }
      case 'dismiss-tutorial': {
        dismissActiveTutorialPrompt(this.state);
        break;
      }
      case 'disable-tutorial': {
        setTutorialEnabled(this.state, false);
        break;
      }
      case 'toggle-tutorial': {
        const tut = ensureTutorialState(this.state);
        setTutorialEnabled(this.state, !tut.enabled);
        if (tut.enabled) {
          stepTutorialMilestones(this.state);
        }
        break;
      }
      case 'tutorial-primary-action': {
        const kind = data.primaryAction as TutorialPrimaryAction | undefined;
        const targetId = data.targetId || 'chamber_starter';
        dismissActiveTutorialPrompt(this.state);
        this.state.activeView = 'cave';

        switch (kind) {
          case 'start_first_dig': {
            this.state.selectedEntity = { type: 'chamber', id: targetId };
            this.digTool = {
              mode: 'freeform_dig',
              originChamberId: targetId,
              digSize: 'small'
            };
            this.inspectorSheetState = 'closed';
            break;
          }
          case 'focus_surface_forage': {
            this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
            this.state.selectedEntity = { type: 'surface', id: 'SURFACE' };
            this.inspectorSheetState = 'peek';
            break;
          }
          case 'focus_empty_chamber_build':
          case 'focus_egg_nest': {
            this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
            this.state.selectedEntity = { type: 'chamber', id: targetId };
            this.inspectorSheetState = 'peek';
            break;
          }
          case 'open_shamans_mind': {
            this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
            this.inspectorSheetState = 'closed';
            this.setActiveModal('mind');
            break;
          }
        }
        break;
      }
      case 'decode-tablet': {
        if (data.tabletId) {
          const res = startTabletDecoding(this.state, data.tabletId);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'move-egg-here': {
        if (data.chamberId) {
          const cave = this.state.caves[this.state.activeCaveId];
          if (cave) {
            const candidate = Object.values(this.state.eggs).find(
              (e) => e.caveId === cave.id && e.nestedSlotIndex === null
            );
            if (!candidate) {
              this.lastActionError = t('main.error.noLooseEggs');
            } else {
              const res = queueEggHaulToNest(this.state, candidate.id, data.chamberId);
              if (!res.ok) this.lastActionError = res.error;
            }
          }
        }
        break;
      }
      case 'toggle-nest-autogather': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          toggleEggNestAutoGather(this.state, chamberId, slotIndex);
        }
        break;
      }
      case 'toggle-cave-breeding': {
        const res = toggleCaveBreeding(this.state);
        if (!res.ok) this.lastActionError = res.error;
        break;
      }
      case 'toggle-critter-breeding': {
        if (data.critterId) {
          const res = toggleCritterBreeding(this.state, data.critterId);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'toggle-all-critter-breeding': {
        const res = toggleAllCrittersBreeding(this.state);
        if (!res.ok) this.lastActionError = res.error;
        break;
      }
      case 'sort-roster': {
        if (isRosterSortColumn(data.sortCol)) {
          this.rosterSort = toggleRosterSort(this.rosterSort, data.sortCol);
        }
        break;
      }
      case 'toggle-roster-columns-picker': {
        this.rosterColumns = {
          ...this.rosterColumns,
          pickerOpen: !this.rosterColumns.pickerOpen
        };
        break;
      }
      case 'toggle-roster-priorities-picker': {
        this.rosterPrioritiesOpen = !this.rosterPrioritiesOpen;
        break;
      }
      case 'step-job-priority': {
        if (isJobPriorityKey(data.priorityKey) && data.delta !== undefined) {
          const cave = this.state.caves[this.state.activeCaveId];
          const delta = Number(data.delta);
          if (cave && Number.isFinite(delta)) {
            const nextVal = getCaveJobPriority(cave, data.priorityKey) + delta;
            const res = setCaveJobPriority(this.state, data.priorityKey, nextVal);
            if (!res.ok) {
              this.lastActionError = res.error;
            } else {
              audioManager.playUiTap();
              this.triggerAutosave();
            }
          }
        }
        break;
      }
      case 'reset-job-priority': {
        if (isJobPriorityKey(data.priorityKey)) {
          const res = resetCaveJobPriority(this.state, data.priorityKey);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else {
            audioManager.playUiTap();
            this.triggerAutosave();
          }
        }
        break;
      }
      case 'reset-all-job-priorities': {
        const res = resetCaveJobPriority(this.state);
        if (!res.ok) {
          this.lastActionError = res.error;
        } else {
          audioManager.playUiTap();
          this.triggerAutosave();
        }
        break;
      }
      case 'toggle-roster-domain-col': {
        if (isCognitiveDomain(data.domain)) {
          this.rosterColumns = toggleRosterDomainColumn(this.rosterColumns, data.domain);
          if (
            this.rosterSort.column === `domain:${data.domain}` &&
            !this.rosterColumns.visibleDomains.includes(data.domain)
          ) {
            this.rosterSort = { ...DEFAULT_ROSTER_SORT };
          }
        }
        break;
      }
      case 'set-all-roster-domain-cols': {
        const enableAll = data.enabled === 'true';
        this.rosterColumns = {
          ...this.rosterColumns,
          visibleDomains: enableAll ? [...ALL_COGNITIVE_DOMAINS] : []
        };
        if (!enableAll && this.rosterSort.column.startsWith('domain:')) {
          this.rosterSort = { ...DEFAULT_ROSTER_SORT };
        }
        break;
      }
      case 'start-critter-rename': {
        const critter = data.critterId ? this.state.critters[data.critterId] : undefined;
        if (critter && critter.needs.health > 0) {
          this.rosterRename = { critterId: critter.id, draft: critter.name };
          this.pendingFocusRenameInput = true;
        }
        break;
      }
      case 'randomize-critter-name': {
        const critterId = data.critterId ?? this.rosterRename.critterId;
        const critter = critterId ? this.state.critters[critterId] : undefined;
        if (critter && critter.needs.health > 0) {
          this.rosterRename = {
            critterId: critter.id,
            draft: generateCritterName(this.state)
          };
          this.pendingSyncRenameInputValue = true;
          this.pendingFocusRenameInput = true;
          audioManager.playUiTap();
        }
        break;
      }
      case 'save-critter-name': {
        const critterId = data.critterId ?? this.rosterRename.critterId;
        const inputEl = document.getElementById('roster-rename-input') as HTMLInputElement | null;
        const rawName = inputEl ? inputEl.value : this.rosterRename.draft;
        if (critterId) {
          this.rosterRename.draft = rawName;
          const res = renameCritter(this.state, critterId, rawName);
          if (!res.ok) {
            this.lastActionError = res.error;
            this.pendingFocusRenameInput = true;
          } else {
            this.rosterRename = { critterId: null, draft: '' };
            if (res.changed) {
              audioManager.playUiTap();
              this.triggerAutosave();
            }
          }
        }
        break;
      }
      case 'cancel-critter-rename': {
        this.rosterRename = { critterId: null, draft: '' };
        break;
      }
      case 'assign-workshop-apprentice': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          const livingShamans = Object.values(this.state.critters).filter(
            (c) =>
              c.caveId === this.state.activeCaveId &&
              c.needs.health > 0 &&
              c.role === 'shaman'
          );
          const workers = Object.values(this.state.critters).filter(
            (c) =>
              c.caveId === this.state.activeCaveId &&
              c.needs.health > 0 &&
              c.role === 'worker' &&
              c.assignment.mode !== 'mission' &&
              !(
                c.assignment.mode === 'chamber' &&
                c.assignment.targetId === chamberId &&
                c.assignment.slotIndex === slotIndex
              )
          );
          const eligible =
            livingShamans.length === 0
              ? [...workers].sort(
                  (a, b) => isMentallyGifted(b).mentalSum - isMentallyGifted(a).mentalSum
                )
              : workers.filter((w) => isMentallyGifted(w).gifted);

          const picked = eligible.find((c) => c.assignment.mode === 'idle') ?? eligible[0];
          if (!picked) {
            this.lastActionError =
              livingShamans.length === 0
                ? t('main.error.noSelfAwakenWorker')
                : t('main.error.noGiftedWorker');
          } else {
            const res = assignCritterToTarget(
              this.state,
              picked.id,
              'chamber',
              chamberId,
              slotIndex
            );
            if (!res.ok) this.lastActionError = res.error;
          }
        }
        break;
      }
      case 'select-starter-chamber': {
        const cave = this.state.caves[this.state.activeCaveId];
        const firstId = Object.keys(cave?.chambers ?? {})[0];
        if (firstId) {
          this.state.selectedEntity = { type: 'chamber', id: firstId };
          this.inspectorSheetState = 'peek';
          this.pendingCollapseChamberId = null;
        }
        break;
      }
      case 'focus-critter': {
        if (data.critterId) {
          this.state.selectedEntity = { type: 'critter', id: data.critterId };
          this.inspectorSheetState = 'peek';
          this.pendingCollapseChamberId = null;
          this.setActiveModal('none');
          this.rosterRename = { critterId: null, draft: '' };
        }
        break;
      }
      case 'dispatch-forage': {
        const res = dispatchSurfaceForage(this.state, data.critterId);
        if (!res.ok) this.lastActionError = res.error;
        break;
      }
      case 'select-mission-type': {
        const mt = (data.missionType ?? 'gather') as MissionType;
        if (MISSION_TYPE_META[mt]) {
          this.missionBoardSelection = {
            type: mt,
            targetNodeId: MISSION_TYPE_META[mt].defaultTargetNodeId,
            squadIds: this.missionBoardSelection.squadIds.slice(0, MISSION_TYPE_META[mt].maxSquadSize)
          };
        }
        break;
      }
      case 'select-mission-target': {
        if (data.nodeId) {
          this.missionBoardSelection.targetNodeId = data.nodeId;
        }
        break;
      }
      case 'toggle-mission-squad': {
        if (data.critterId) {
          const maxSq = MISSION_TYPE_META[this.missionBoardSelection.type].maxSquadSize;
          const exists = this.missionBoardSelection.squadIds.includes(data.critterId);
          if (exists) {
            this.missionBoardSelection.squadIds = this.missionBoardSelection.squadIds.filter(
              (id) => id !== data.critterId
            );
          } else if (this.missionBoardSelection.squadIds.length < maxSq) {
            this.missionBoardSelection.squadIds = [
              ...this.missionBoardSelection.squadIds,
              data.critterId
            ];
          } else {
            this.lastActionError = t('main.error.missionMaxSquad', {
              label: MISSION_TYPE_META[this.missionBoardSelection.type].label,
              max: maxSq
            });
          }
        }
        break;
      }
      case 'dispatch-regional-mission': {
        const mt = (data.missionType ?? this.missionBoardSelection.type) as MissionType;
        const res = dispatchRegionalMission(this.state, {
          type: mt,
          targetNodeId: data.targetNodeId || this.missionBoardSelection.targetNodeId,
          critterIds:
            this.missionBoardSelection.squadIds.length > 0
              ? [...this.missionBoardSelection.squadIds]
              : undefined
        });
        if (!res.ok) {
          this.lastActionError = res.error;
        } else {
          this.missionBoardSelection.squadIds = [];
        }
        break;
      }
      case 'inscribe-clay-tablet': {
        if (data.chamberId && data.slotIndex !== undefined && data.factId) {
          const res = queueClayworksTabletInscription(
            this.state,
            data.chamberId,
            Number(data.slotIndex),
            data.factId
          );
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'cancel-clay-inscribe': {
        if (data.chamberId && data.slotIndex !== undefined) {
          const res = cancelClayworksTabletInscription(
            this.state,
            data.chamberId,
            Number(data.slotIndex)
          );
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'rally-defenders': {
        this.resourcePopoverOpen = false;
        const res = rallyDefenders(this.state);
        if (!res.ok) this.lastActionError = res.error;
        break;
      }
      case 'open-raid-parley': {
        this.resourcePopoverOpen = false;
        const raid = data.raidId ? this.state.raids?.[data.raidId] : undefined;
        if (raid) {
          const opts = getRaidParleyOptions(this.state, raid);
          if (opts.length > 0) {
            this.state.speed = 0;
            this.state.pendingEvents.unshift({
              id: `ev_parley_${raid.id}_${this.state.tick}`,
              tick: this.state.tick,
              title: t('main.parley.title', { label: raid.label }),
              body: t('main.parley.body'),
              tone: 'warning',
              raidId: raid.id,
              choices: [
                ...opts
                  .filter((o) => o.available)
                  .map((o) => ({
                    id: o.id,
                    label: o.label,
                    description: o.costSummary
                  })),
                {
                  id: 'cancel',
                  label: t('main.parley.cancelLabel'),
                  description: t('main.parley.cancelDesc')
                }
              ]
            });
          }
        }
        break;
      }
      case 'start-freeform-dig': {
        if (data.chamberId) {
          this.pendingCollapseChamberId = null;
          this.mobileMenuOpen = false;
          this.resourcePopoverOpen = false;
          this.inspectorSheetState = 'closed';
          this.digTool = {
            mode: 'freeform_dig',
            originChamberId: data.chamberId,
            digSize: 'small'
          };
        }
        break;
      }
      case 'set-dig-size': {
        if (
          data.digSize === 'small' ||
          (data.digSize === 'large' && this.state.progression.facts.includes('large_chambers'))
        ) {
          this.digTool = {
            ...this.digTool,
            digSize: data.digSize
          };
        }
        break;
      }
      case 'start-cross-tunnel': {
        if (data.chamberId) {
          this.pendingCollapseChamberId = null;
          this.mobileMenuOpen = false;
          this.resourcePopoverOpen = false;
          this.inspectorSheetState = 'closed';
          this.digTool = {
            mode: 'cross_tunnel',
            originChamberId: data.chamberId,
            digSize: 'small'
          };
        }
        break;
      }
      case 'cancel-dig-tool': {
        this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        break;
      }
      case 'dig-pocket': {
        if (data.pocketId) {
          const res = planPocketChamberDig(this.state, data.pocketId);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else {
            audioManager.playUiTap();
            this.autoAssignOneIdleWorker(res.chamberId, null);
          }
        }
        break;
      }
      case 'expand-large': {
        if (data.chamberId) {
          const res = startExpandChamberToLarge(this.state, data.chamberId);
          if (!res.ok) this.lastActionError = res.error;
          else {
            audioManager.playUiTap();
            this.autoAssignOneIdleWorker(data.chamberId, null);
          }
        }
        break;
      }
      case 'build-component': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        const comp = data.component as ComponentType;
        if (chamberId && !Number.isNaN(slotIndex) && comp) {
          const res = queueSlotComponentBuild(this.state, chamberId, slotIndex, comp);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else {
            audioManager.playUiTap();
            this.autoAssignOneIdleWorker(chamberId, slotIndex);
          }
        }
        break;
      }
      case 'dismantle-slot': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          const res = cancelOrDismantleSlot(this.state, chamberId, slotIndex);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'toggle-fire-pit': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          toggleFirePitLit(this.state, chamberId, slotIndex);
        }
        break;
      }
      case 'toggle-slot-category': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        const category = data.category as ItemCategory;
        if (chamberId && !Number.isNaN(slotIndex) && category) {
          toggleSlotAllowedCategory(this.state, chamberId, slotIndex, category);
        }
        break;
      }
      case 'toggle-forage-category': {
        const cat = data.forageCat as ForageCategoryTag;
        if (cat) toggleCaveForageCategory(this.state, cat);
        break;
      }
      case 'toggle-shaman-autopilot': {
        toggleShamanForageAutoPilot(this.state);
        break;
      }
      case 'equip-critter-item': {
        if (data.critterId && data.itemId) {
          const res = equipItemOnCritter(this.state, data.critterId, data.itemId);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'unequip-critter-slot': {
        if (data.critterId && data.equipSlot) {
          const res = unequipSlotOnCritter(
            this.state,
            data.critterId,
            data.equipSlot as keyof CritterEquipment
          );
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'craft-slot-item': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        const itemId = data.itemId;
        if (chamberId && !Number.isNaN(slotIndex) && itemId) {
          const res = queueSlotEquipmentCraft(this.state, chamberId, slotIndex, itemId, 1);
          if (!res.ok) {
            this.lastActionError = res.error;
          } else {
            const cave = this.state.caves[this.state.activeCaveId];
            const slot = cave?.chambers[chamberId]?.slots[slotIndex];
            const alreadyStaffed = Object.values(this.state.critters).some(
              (c) =>
                c.needs.health > 0 &&
                c.assignment.mode === 'chamber' &&
                c.assignment.targetId === chamberId &&
                c.assignment.slotIndex === slotIndex
            );
            if (!alreadyStaffed && slot?.component === 'shaman_workshop') {
              const shamanPick = this.pickAssignableShamanForWorkshop(chamberId, slotIndex);
              if (shamanPick.ok) {
                assignCritterToTarget(
                  this.state,
                  shamanPick.critter.id,
                  'chamber',
                  chamberId,
                  slotIndex
                );
              }
            } else if (!alreadyStaffed) {
              this.autoAssignOneIdleWorker(chamberId, slotIndex);
            }
          }
        }
        break;
      }
      case 'cancel-slot-craft': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          const res = cancelSlotEquipmentCraft(this.state, chamberId, slotIndex);
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'collapse-tunnel': {
        if (data.connectionId) {
          const res = collapseTunnel(this.state, data.connectionId);
          if (!res.ok) this.lastActionError = res.error;
          else audioManager.playUiTap();
        }
        break;
      }
      case 'collapse-chamber': {
        if (data.chamberId) {
          const res = collapseChamber(this.state, data.chamberId);
          if (res.ok) {
            this.pendingCollapseChamberId = null;
            if (!this.state.selectedEntity) {
              this.inspectorSheetState = 'closed';
            }
            if (this.digTool.originChamberId === data.chamberId) {
              this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
            }
            audioManager.playUiTap();
          } else if (res.requiresConfirmation) {
            this.pendingCollapseChamberId = data.chamberId;
          } else {
            this.pendingCollapseChamberId = null;
            this.lastActionError = res.error;
          }
        }
        break;
      }
      case 'confirm-collapse-chamber': {
        if (data.chamberId) {
          const res = collapseChamber(this.state, data.chamberId, {
            forceDestroyLooseItems: true
          });
          this.pendingCollapseChamberId = null;
          if (res.ok) {
            if (!this.state.selectedEntity) {
              this.inspectorSheetState = 'closed';
            }
            if (this.digTool.originChamberId === data.chamberId) {
              this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
            }
            audioManager.playUiTap();
          } else {
            this.lastActionError = res.error;
          }
        }
        break;
      }
      case 'cancel-collapse-chamber': {
        this.pendingCollapseChamberId = null;
        break;
      }
      case 'install-connection-enhancement': {
        if (data.connectionId && data.enhancement) {
          const res = installConnectionEnhancement(
            this.state,
            data.connectionId,
            data.enhancement as EnhancementType
          );
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'assign-chamber-worker': {
        if (data.chamberId) {
          const picked = this.pickAssignableAdult(data.chamberId, null);
          if (!picked) {
            this.lastActionError = t('main.error.noAvailableAdult');
          } else {
            const res = assignCritterToTarget(
              this.state,
              picked.id,
              'chamber',
              data.chamberId,
              null
            );
            if (!res.ok) this.lastActionError = res.error;
          }
        }
        break;
      }
      case 'unassign-chamber-worker': {
        if (data.chamberId) {
          const worker = Object.values(this.state.critters).find(
            (c) =>
              c.assignment.mode === 'chamber' && c.assignment.targetId === data.chamberId
          );
          if (worker) {
            assignCritterToTarget(this.state, worker.id, 'idle');
          }
        }
        break;
      }
      case 'assign-slot-worker': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          const cave = this.state.caves[this.state.activeCaveId];
          const slot = cave?.chambers[chamberId]?.slots[slotIndex];

          if (slot && slot.component === 'shaman_workshop' && !slot.buildingComponent) {
            const shamanPick = this.pickAssignableShamanForWorkshop(chamberId, slotIndex);
            if (!shamanPick.ok) {
              this.lastActionError = shamanPick.error;
            } else {
              const res = assignCritterToTarget(
                this.state,
                shamanPick.critter.id,
                'chamber',
                chamberId,
                slotIndex
              );
              if (!res.ok) this.lastActionError = res.error;
            }
          } else {
            const picked = this.pickAssignableAdult(chamberId, slotIndex);
            if (!picked) {
              this.lastActionError = t('main.error.noOtherAvailableAdult');
            } else {
              const res = assignCritterToTarget(
                this.state,
                picked.id,
                'chamber',
                chamberId,
                slotIndex
              );
              if (!res.ok) this.lastActionError = res.error;
            }
          }
        }
        break;
      }
      case 'unassign-slot-worker': {
        const chamberId = data.chamberId;
        const slotIndex = Number(data.slotIndex);
        if (chamberId && !Number.isNaN(slotIndex)) {
          const worker = Object.values(this.state.critters).find(
            (c) =>
              c.assignment.mode === 'chamber' &&
              c.assignment.targetId === chamberId &&
              c.assignment.slotIndex === slotIndex
          );
          if (worker) {
            assignCritterToTarget(this.state, worker.id, 'idle');
          }
        }
        break;
      }
      case 'set-critter-idle': {
        if (data.critterId) {
          const res = assignCritterToTarget(this.state, data.critterId, 'idle');
          if (!res.ok) this.lastActionError = res.error;
        }
        break;
      }
      case 'resolve-event': {
        const frontEvent = this.state.pendingEvents[0];
        if (data.missionId) {
          this.missionOutcome = resolveMissionChoice(
            this.state,
            data.missionId,
            data.choiceId ?? 'engage'
          );
        } else if (frontEvent?.raidId) {
          this.state.pendingEvents.shift();
          if (data.choiceId && data.choiceId !== 'cancel') {
            const res = parleyWithRaid(
              this.state,
              frontEvent.raidId,
              data.choiceId as ParleyOption['id']
            );
            if (!res.ok) this.lastActionError = res.error;
          }
        } else if (frontEvent?.prodigyCritterId) {
          resolveProdigyAwakeningChoice(
            this.state,
            frontEvent.prodigyCritterId,
            data.choiceId ?? 'accept_awakening'
          );
        } else {
          this.state.pendingEvents.shift();
        }
        break;
      }
      case 'continue-mission-outcome': {
        this.missionOutcome = null;
        break;
      }
      case 'return-from-mission-outcome': {
        if (data.missionId) {
          recallMission(this.state, data.missionId);
        }
        this.missionOutcome = null;
        break;
      }
      case 'open-mind-from-outcome': {
        this.missionOutcome = null;
        this.setActiveModal('mind');
        break;
      }
    }
  }

  private setActiveModal(nextModal: ActiveBottomModal): void {
    const prevModal = this.activeModal;
    const speedRes = transitionModalSpeed(
      prevModal,
      nextModal,
      this.state.speed,
      this.mindModalPrevSpeed
    );
    this.state.speed = speedRes.speed;
    this.mindModalPrevSpeed = speedRes.savedMindSpeed;
    this.activeModal = nextModal;
    if (nextModal !== 'log') {
      this.selectedLogId = null;
    }
    if (nextModal !== 'roster') {
      this.rosterRename = { critterId: null, draft: '' };
    }
  }

  private pickAssignableShamanForWorkshop(
    chamberId: string,
    slotIndex: number
  ): { ok: true; critter: Critter } | { ok: false; error: string } {
    const livingShamans = Object.values(this.state.critters).filter(
      (c) =>
        c.caveId === this.state.activeCaveId &&
        c.needs.health > 0 &&
        c.role === 'shaman'
    );
    if (livingShamans.length === 0) {
      return { ok: false, error: t('main.error.noLivingShaman') };
    }

    const candidates = livingShamans.filter(
      (c) =>
        !(
          c.assignment.mode === 'chamber' &&
          c.assignment.targetId === chamberId &&
          c.assignment.slotIndex === slotIndex
        )
    );
    if (candidates.length === 0) {
      return { ok: false, error: t('main.error.shamanAlreadyStaffed') };
    }

    const available = candidates.filter((c) => c.assignment.mode !== 'mission');
    if (available.length === 0) {
      const names = candidates.map((c) => c.name).join(', ');
      return {
        ok: false,
        error: t('main.error.shamanOnMission', { names })
      };
    }

    const chosen = available.find((c) => c.assignment.mode === 'idle') ?? available[0];
    return { ok: true, critter: chosen };
  }

  private pickAssignableAdult(chamberId: string, slotIndex: number | null) {
    const adults = Object.values(this.state.critters).filter(
      (c) =>
        c.caveId === this.state.activeCaveId &&
        c.needs.health > 0 &&
        c.role !== 'hatchling' &&
        c.assignment.mode !== 'mission' &&
        !(
          c.assignment.mode === 'chamber' &&
          c.assignment.targetId === chamberId &&
          c.assignment.slotIndex === slotIndex
        )
    );
    return adults.find((c) => c.assignment.mode === 'idle') ?? adults[0] ?? null;
  }

  private autoAssignOneIdleWorker(chamberId: string, slotIndex: number | null): void {
    const idle = Object.values(this.state.critters).find(
      (c) =>
        c.caveId === this.state.activeCaveId &&
        c.needs.health > 0 &&
        c.role !== 'hatchling' &&
        c.assignment.mode === 'idle'
    );
    if (idle) {
      assignCritterToTarget(this.state, idle.id, 'chamber', chamberId, slotIndex, {
        pinned: false
      });
    }
  }

  private isCompactViewport(): boolean {
    return this.host.width < MOBILE_BREAKPOINT_PX;
  }

  private fitCameraForCurrentScene(focusStarter = false): void {
    if (this.state.phase === 'intro') {
      this.host.fitWorld(1120, 720);
      if (this.isCompactViewport() && this.state.intro) {
        const focusNode =
          this.state.intro.nodes[this.state.intro.playerNodeId];
        if (focusNode) {
          this.host.focusWorldPoint(focusNode.pos.x, focusNode.pos.y, 0.56);
        }
      }
      return;
    }

    this.host.fitWorld(WORLD_WIDTH, WORLD_HEIGHT);
    if (
      focusStarter &&
      this.isCompactViewport() &&
      this.state.phase === 'playing' &&
      this.state.activeView === 'cave'
    ) {
      const cave = this.state.caves[this.state.activeCaveId];
      const starter = cave
        ? cave.chambers['chamber_starter'] ?? Object.values(cave.chambers)[0]
        : undefined;
      const targetPos = starter?.pos ?? STARTER_CHAMBER_POS;
      this.host.focusWorldPoint(targetPos.x, targetPos.y, 0.72);
    }
  }

  private getTouchHitPadding(pointerType?: string): number {
    const isTouchLike = pointerType === 'touch' || (this.isCompactViewport() && pointerType !== 'mouse');
    if (!isTouchLike) return 0;
    const minTouchWorldR = 22 / Math.max(0.45, this.host.camera.scale);
    return Math.max(0, Math.min(24, minTouchWorldR - 16));
  }

  private handleCanvasClick(worldPos: Point2D, pointerType?: string): void {
    this.lastActionError = null;
    this.pendingCollapseChamberId = null;
    const hitPaddingWorld = this.getTouchHitPadding(pointerType);

    if (this.state.phase === 'intro' && this.state.intro) {
      const hitNodeId = hitTestIntroNode(this.state.intro, worldPos, hitPaddingWorld);
      if (!hitNodeId) {
        this.inspectorSheetState = 'closed';
        this.syncDom(true);
        return;
      }
      const prevPhase = this.state.phase;
      if (this.state.intro.movingToNodeId) {
        this.state = beginIntroMove(this.state, hitNodeId);
      } else if (hitNodeId === this.state.intro.playerNodeId) {
        this.state = performIntroGrab(this.state);
      } else if (canMoveIntroNode(this.state.intro, hitNodeId)) {
        this.state = beginIntroMove(this.state, hitNodeId);
      }
      if (prevPhase === 'intro' && this.state.phase === 'playing') {
        audioManager.resetDeltas(this.state);
        this.inspectorSheetState = 'closed';
        this.fitCameraForCurrentScene(true);
        this.triggerAutosave();
      } else {
        this.inspectorSheetState = 'peek';
      }
      this.syncDom(true);
      return;
    }

    if (this.state.phase !== 'playing') return;

    if (this.state.activeView === 'world') {
      const hitWorld = hitTestWorldNode(this.state, worldPos, hitPaddingWorld);
      this.state.selectedEntity = hitWorld ? { type: 'worldNode', id: hitWorld } : null;
      this.inspectorSheetState = hitWorld ? 'peek' : 'closed';
      this.syncDom(true);
      return;
    }

    const cave = this.state.caves[this.state.activeCaveId];
    if (!cave) return;

    // Active Dig Tool interaction
    if (this.digTool.mode === 'freeform_dig' && this.digTool.originChamberId) {
      const hit = hitTestCaveScene(cave, this.state.critters, worldPos, hitPaddingWorld);
      if (hit?.type === 'pocket') {
        const res = planPocketChamberDig(this.state, hit.id, this.digTool.originChamberId);
        if (res.ok) {
          audioManager.playUiTap();
          this.autoAssignOneIdleWorker(res.chamberId, null);
          this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        } else {
          this.lastActionError = res.error;
        }
      } else {
        const res = planFreeformChamberDig(
          this.state,
          this.digTool.originChamberId,
          worldPos,
          this.digTool.digSize
        );
        if (res.ok) {
          audioManager.playUiTap();
          this.autoAssignOneIdleWorker(res.chamberId, null);
          this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
        } else {
          this.lastActionError = res.error;
        }
      }
      this.syncDom(true);
      return;
    }

    if (this.digTool.mode === 'cross_tunnel' && this.digTool.originChamberId) {
      const hit = hitTestCaveScene(cave, this.state.critters, worldPos, hitPaddingWorld);
      if (hit?.type === 'chamber') {
        const res = connectExistingChambers(
          this.state,
          this.digTool.originChamberId,
          hit.id
        );
        if (!res.ok) this.lastActionError = res.error;
        else audioManager.playUiTap();
        this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
      } else {
        this.lastActionError = t('main.error.crossTunnelClick');
      }
      this.syncDom(true);
      return;
    }

    // Standard selection hit-testing
    const hit = hitTestCaveScene(cave, this.state.critters, worldPos, hitPaddingWorld);
    this.state.selectedEntity = hit;
    this.inspectorSheetState = hit ? 'peek' : 'closed';
    this.syncDom(true);
  }

  private async handleFileImport(): Promise<void> {
    const file = this.fileInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = importSave(text);
    if (!res.ok) {
      alert(t('main.alert.importFailed', { error: res.error }));
      return;
    }
    this.state = res.saveFile.state;
    audioManager.resetDeltas(this.state);
    this.digTool = { mode: 'none', originChamberId: null, digSize: 'small' };
    this.pendingCollapseChamberId = null;
    this.activeModal = 'none';
    this.mindModalPrevSpeed = null;
    this.quickStartOpen = false;
    this.missionOutcome = null;
    this.mobileMenuOpen = false;
    this.resourcePopoverOpen = false;
    this.inspectorSheetState = 'closed';
    this.fitCameraForCurrentScene(true);
    this.syncDom(true);
  }

  private triggerAutosave(): void {
    if (this.state.phase !== 'playing' && this.state.phase !== 'intro') return;
    const savedAt = saveAutosave(this.state);
    if (savedAt) {
      const d = new Date(savedAt);
      this.lastAutosaveLabel = d.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    }
  }

  private patchElement(key: string, el: HTMLElement, nextHtml: string, hideWhenEmpty = true): void {
    if (hideWhenEmpty) {
      el.classList.toggle('hidden', nextHtml.trim().length === 0);
    }
    if (this.htmlCache[key] !== nextHtml) {
      this.htmlCache[key] = nextHtml;
      patchHtmlContent(el, nextHtml);
    }
  }

  private syncDom(force: boolean): void {
    if (!force && this.isPointerDownInUi) return;
    this.pendingDeferredSync = false;

    const compact = this.isCompactViewport();

    this.patchElement(
      'topLeft',
      this.elTopLeft,
      renderTopLeftHudHtml(this.state, {
        compact,
        resourcePopoverOpen: this.resourcePopoverOpen
      })
    );
    this.patchElement(
      'topRight',
      this.elTopRight,
      renderTopRightHudHtml(
        this.state,
        this.lastAutosaveLabel,
        audioManager.getPrefs(),
        this.audioPopoverOpen,
        {
          compact,
          mobileMenuOpen: this.mobileMenuOpen
        }
      )
    );
    this.patchElement(
      'digBanner',
      this.elDigBanner,
      compact
        ? renderDigToolBannerHtml(this.state, this.digTool, this.lastActionError)
        : ''
    );
    this.elInspector.classList.toggle(
      'sheet-closed',
      compact && this.inspectorSheetState === 'closed'
    );
    this.elInspector.classList.toggle(
      'sheet-peek',
      compact && this.inspectorSheetState === 'peek'
    );
    this.elInspector.classList.toggle(
      'sheet-expanded',
      compact && this.inspectorSheetState === 'expanded'
    );
    this.patchElement(
      'inspector',
      this.elInspector,
      renderInspectorHtml(
        this.state,
        this.digTool,
        this.lastActionError,
        this.pendingCollapseChamberId,
        {
          compact,
          sheetState: this.inspectorSheetState
        }
      )
    );
    this.patchElement(
      'bottomBar',
      this.elBottomBar,
      renderBottomBarHtml(this.state, this.activeModal)
    );
    if (this.rosterRename.critterId) {
      const target = this.state.critters[this.rosterRename.critterId];
      if (this.activeModal !== 'roster' || !target || target.needs.health <= 0) {
        this.rosterRename = { critterId: null, draft: '' };
        this.pendingFocusRenameInput = false;
        this.pendingSyncRenameInputValue = false;
      }
    }
    this.elSystemModal.classList.toggle('roster-modal', this.activeModal === 'roster');
    this.patchElement(
      'systemModal',
      this.elSystemModal,
      renderSystemModalHtml(
        this.state,
        this.activeModal,
        this.lastActionError,
        this.selectedLogId,
        this.missionBoardSelection,
        this.rosterSort,
        this.rosterColumns,
        this.rosterRename,
        this.rosterPrioritiesOpen
      )
    );
    if (this.pendingSyncRenameInputValue || this.pendingFocusRenameInput) {
      const inputEl = document.getElementById('roster-rename-input') as HTMLInputElement | null;
      if (inputEl) {
        if (this.pendingSyncRenameInputValue) {
          inputEl.value = this.rosterRename.draft;
        }
        if (this.pendingFocusRenameInput) {
          inputEl.focus();
          inputEl.select();
        }
      }
      this.pendingSyncRenameInputValue = false;
      this.pendingFocusRenameInput = false;
    }

    const backdropHtml = renderBackdropModalHtml(
      this.state,
      this.quickStartOpen,
      this.draftSelection,
      this.contemplationOpen,
      this.missionOutcome
    );
    this.patchElement('backdrop', this.elBackdrop, backdropHtml ?? '');
  }

  private loop = (nowMs: number): void => {
    const dtSec = Math.min(0.25, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (this.state.phase === 'intro' && this.state.intro?.movingToNodeId) {
      const prevPhase = this.state.phase;
      const res = stepIntroTravel(this.state, dtSec);
      this.state = res.state;
      if (res.arrived) {
        if (prevPhase === 'intro' && this.state.phase === 'playing') {
          audioManager.resetDeltas(this.state);
          this.inspectorSheetState = 'closed';
          this.fitCameraForCurrentScene(true);
          this.triggerAutosave();
        }
        this.syncDom(true);
      }
    }

    // Fixed-timestep simulation accumulator (auto-pauses for blocking modals; Shaman's Mind uses normal pause speed)
    const modalBlocking =
      this.missionOutcome !== null ||
      this.state.pendingEvents.length > 0 ||
      Boolean(this.state.tutorial?.activePrompt) ||
      this.contemplationOpen ||
      isModalBlockingSimulation(this.activeModal);
    if (this.state.phase === 'playing' && this.state.speed > 0 && !modalBlocking) {
      const rate =
        this.state.speed === 2 ? TICKS_PER_SECOND_2X : TICKS_PER_SECOND_1X;
      const stepSec = 1 / rate;
      this.accumulatorSec += dtSec;

      let stepped = false;
      while (this.accumulatorSec >= stepSec) {
        this.accumulatorSec -= stepSec;
        stepSimulation(this.state);
        stepped = true;
        if (this.state.phase !== 'playing') {
          this.accumulatorSec = 0;
          break;
        }
      }
      if (stepped) {
        this.syncDom(false);
      }
    }

    // 30-second localStorage autosave
    if (nowMs - this.lastAutosaveMs >= AUTOSAVE_INTERVAL_MS) {
      this.lastAutosaveMs = nowMs;
      this.triggerAutosave();
      this.syncDom(false);
    }

    // Read-only procedural audio observer pass
    audioManager.update(this.state, nowMs, modalBlocking);

    // Read-only Canvas render pass
    const timeSec = nowMs / 1000;
    if (this.state.phase === 'intro' && this.state.intro) {
      renderIntroScene(this.host, this.state.intro, timeSec);
    } else if (this.state.phase === 'playing' || this.state.phase === 'gameover') {
      if (this.state.activeView === 'world') {
        renderWorldScene(this.host, this.state, timeSec);
      } else {
        renderCaveScene(this.host, this.state, this.digTool, timeSec);
      }
    } else {
      // Title Screen ambient mountain vista backdrop behind title card
      renderTitleBackdrop(this.host, timeSec);
    }

    requestAnimationFrame(this.loop);
  };
}

function renderTitleBackdrop(host: CanvasHost, timeSec: number): void {
  const ctx = host.ctx;
  ctx.save();
  ctx.scale(host.dpr, host.dpr);
  const g = ctx.createLinearGradient(0, 0, host.width, host.height);
  g.addColorStop(0, '#2a1617');
  g.addColorStop(0.5, '#192231');
  g.addColorStop(1, '#101622');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, host.width, host.height);

  for (let i = 0; i < 28; i++) {
    const x = ((i * 73 + timeSec * 18) % host.width);
    const y = host.height - ((i * 53 + timeSec * 24) % host.height);
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 190, 105, 0.35)';
    ctx.fill();
  }
  ctx.restore();
}

new CritterCaveApp();
