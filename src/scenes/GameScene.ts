import Phaser from 'phaser';
import {
  TILE, WORLD_W, WORLD_H, VIEW_W, VIEW_H,
  CAMERA_SPEED, EDGE_SCROLL_PX,
  Side, SIDE, Race, Difficulty, DIFFICULTY, COLORS, RACE_COLOR,
  UNIT, BUILDING, UnitKind, BuildingKind, UPGRADES, UpgradeType,
  RESOURCE, FOG, FEEL, VISUALS
} from '../config';
import { TileMap, TileType } from '../world/TileMap';
import { generateMap, MapLayout } from '../world/MapGenerator';
import { FogOfWar } from '../world/FogOfWar';
import { Unit } from '../entities/Unit';
import { Building } from '../entities/Building';
import { ResourceNode } from '../entities/ResourceNode';
import { IEntity } from '../entities/Entity';
import { findPath } from '../systems/Pathfinding';
import { Economy } from '../systems/Economy';
import { runAI, AIState } from '../systems/AI';
import { SaveData } from '../systems/SaveSystem';
import { EffectsSystem } from '../systems/EffectsSystem';
import { AudioSystem } from '../systems/AudioSystem';
import { formationSlots } from '../systems/Formation';
import { nearestReachableWalkable } from '../world/MapValidation';

export interface GameInit {
  playerRace: Race;
  difficulty?: Difficulty;
  seed?: number;
}

export class GameScene extends Phaser.Scene {
  map!: TileMap;
  layout!: MapLayout;
  units: Unit[] = [];
  buildings: Building[] = [];
  resources: ResourceNode[] = [];
  projectiles: Projectile[] = [];
  selected: Unit[] = [];
  selectedBuilding: Building | null = null;
  economy = new Economy();
  fog!: FogOfWar;
  effects!: EffectsSystem;
  audio!: AudioSystem;
  playerRace: Race = 'alliance';
  aiRace: Race = 'horde';
  difficulty: Difficulty = 'normal';
  seed = 42;
  aiState: AIState = { phase: 'economy', nextCheckMs: 0, armyTargetScore: 9, regroupUntilMs: 0, lastPressureMs: 0 };

  private tileLayer!: Phaser.GameObjects.Container;
  private waterTiles: Phaser.GameObjects.Image[] = [];
  private waterPhase = 0;
  private cameraVel = { x: 0, y: 0 };
  private selectionRect!: Phaser.GameObjects.Graphics;
  private footprint!: Phaser.GameObjects.Graphics;
  private rallyGraphics!: Phaser.GameObjects.Graphics;
  private selectionRings: Phaser.GameObjects.Sprite[] = [];
  private buildingSelectionRing: Phaser.GameObjects.Sprite | null = null;
  private placementKind: BuildingKind | null = null;
  private placementGhost: Phaser.GameObjects.Sprite | null = null;
  private attackMoveMode = false;
  private dragStart: { x: number; y: number } | null = null;
  private panStart: { x: number; y: number; sx: number; sy: number } | null = null;
  private controlGroups: Record<number, Unit[]> = {};
  private lastCombatTickMs = 0;
  private lastFogTickMs = 0;
  private lastAITickMs = 0;
  private lastUnderAttackMs = -9999;
  private lastClick: { kind: UnitKind; time: number } | null = null;
  private cursorKeys!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasdKeys!: { W: Phaser.Input.Keyboard.Key, A: Phaser.Input.Keyboard.Key, S: Phaser.Input.Keyboard.Key, D: Phaser.Input.Keyboard.Key };
  private gameOver = false;
  private cursorSprite!: Phaser.GameObjects.Image;
  private lastCursorKey = 'cursor_default';
  private lastCursorCheckMs = 0;
  private lastHoveredEntity: any = null;
  public selectedOther: any = null;
  public deadHeroes: Array<{ kind: UnitKind; respawnTimer: number; costGold: number; deathCount: number }> = [];

  private onUiBuild = (kind: BuildingKind): void => this.beginPlacement(kind);
  private onUiTrain = (kind: UnitKind): void => this.requestTrain(kind);
  private onUiStop = (): void => this.commandStop();
  private onUiCenterTownhall = (): void => this.centerOnTownhall();
  private onUiMinimapClick = (wx: number, wy: number): void => { this.cameras.main.centerOn(wx, wy); };
  private onUiCastSkill = (hero: Unit): void => this.castSkill(hero);

  constructor() { super('GameScene'); }

  init(data: GameInit): void {
    this.playerRace = data.playerRace ?? 'alliance';
    this.aiRace = this.playerRace === 'alliance' ? 'horde' : 'alliance';
    this.difficulty = data.difficulty ?? 'normal';
    this.seed = data.seed ?? Math.floor(Math.random() * 100000);
    this.units = []; this.buildings = []; this.resources = [];
    this.projectiles = []; this.selected = []; this.selectedBuilding = null;
    this.selectionRings = []; this.buildingSelectionRing = null;
    this.placementKind = null; this.placementGhost = null;
    this.attackMoveMode = false; this.dragStart = null; this.panStart = null;
    this.controlGroups = {}; this.gameOver = false;
    this.lastUnderAttackMs = -9999;
    this.lastClick = null;
    this.aiState = {
      phase: 'economy',
      nextCheckMs: 0,
      armyTargetScore: DIFFICULTY[this.difficulty].attackScore,
      regroupUntilMs: 0,
      lastPressureMs: 0
    };
    this.economy = new Economy();
  }

  create(): void {
    this.effects = new EffectsSystem(this);
    this.audio = new AudioSystem(this);
    this.layout = generateMap(this.seed);
    this.map = this.layout.map;

    this.cameras.main.setBounds(0, 0, WORLD_W, WORLD_H);
    this.cameras.main.setBackgroundColor('#2a4a22');
    this.effects.setupPostFX();
    this.effects.setupVignette();

    this.economy.register(SIDE.player, this.playerRace, 430, 230, 0);
    this.economy.register(SIDE.ai, this.aiRace, 430, 230, 0);

    this.drawTiles();
    this.spawnInitial();

    this.fog = new FogOfWar(this, this.map);
    this.initialReveal();
    this.fog.redraw();
    this.applyVisibility();

    this.selectionRect = this.add.graphics().setDepth(1200).setScrollFactor(0);
    this.footprint = this.add.graphics().setDepth(510);
    this.rallyGraphics = this.add.graphics().setDepth(75);

    // Custom cursor sprite (hides native)
    this.input.setDefaultCursor('none');
    this.cursorSprite = this.add.image(VIEW_W / 2, VIEW_H / 2, 'cursor_default')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(2000);

    this.setupInput();

    this.scene.launch('UIScene', { playerSide: SIDE.player, difficulty: this.difficulty });

    // Ambient audio starts once user has interacted (audioctx resumes on first sound)
    this.input.once('pointerdown', () => this.audio.startAmbient());

    this.game.events.on('ui-build', this.onUiBuild);
    this.game.events.on('ui-train', this.onUiTrain);
    this.game.events.on('ui-stop', this.onUiStop);
    this.game.events.on('ui-center-townhall', this.onUiCenterTownhall);
    this.game.events.on('ui-minimap-click', this.onUiMinimapClick);
    this.game.events.on('ui-cast-skill', this.onUiCastSkill);
    this.game.events.on('ui-load', this.onUiLoad);

    this.economy.events.on('upgrade-completed', (side: Side, type: UpgradeType, level: number) => {
      for (const u of this.units) {
        if (u.side === side) {
          if (type === 'weapons' && (u.unitKind === 'footman' || u.unitKind === 'archer' || u.unitKind === 'knight')) {
            u.atk = UNIT[u.unitKind].atk + level * 2;
          }
          if (type === 'armor' && (u.unitKind === 'footman' || u.unitKind === 'archer' || u.unitKind === 'knight')) {
            const hpDiff = 15;
            u.maxHp = UNIT[u.unitKind].hp + level * 15;
            u.hp += hpDiff;
            u.hb.update();
          }
          if (type === 'gathering' && u.unitKind === 'worker') {
            u.gatherSpeed = 1 + level * 0.2;
          }
        }
      }
    });

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.game.events.off('ui-build', this.onUiBuild);
      this.game.events.off('ui-train', this.onUiTrain);
      this.game.events.off('ui-stop', this.onUiStop);
      this.game.events.off('ui-cast-skill', this.onUiCastSkill);
      this.game.events.off('ui-center-townhall', this.onUiCenterTownhall);
      this.game.events.off('ui-minimap-click', this.onUiMinimapClick);
      this.game.events.off('ui-load', this.onUiLoad);
      this.economy.events.removeAllListeners('upgrade-completed');
      this.cancelPlacement();
    });
  }

  private drawTiles(): void {
    this.tileLayer = this.add.container(0, 0);
    this.tileLayer.setDepth(0);
    this.waterTiles = [];
    for (let y = 0; y < this.map.h; y++) {
      for (let x = 0; x < this.map.w; x++) {
        const t = this.map.get(x, y);
        const key = t === 4 /* Water */ ? 'tile_water_0' : this.map.tileTextureKey(t);
        const s = this.add.image(x * TILE, y * TILE, key).setOrigin(0, 0);
        this.tileLayer.add(s);
        if (t === 4) this.waterTiles.push(s);
      }
    }
    this.drawTileOverlays();
    // Render decals above tiles
    const decalContainer = this.add.container(0, 0);
    decalContainer.setDepth(1);
    for (const d of this.layout.decals) {
      if (!this.textures.exists(d.key)) continue;
      const img = this.add.image(d.x, d.y, d.key).setScale(d.scale).setRotation(d.rotation);
      decalContainer.add(img);
    }
    // Water animation tick
    this.time.addEvent({
      delay: 260,
      loop: true,
      callback: () => {
        this.waterPhase = (this.waterPhase + 1) % 4;
        const key = `tile_water_${this.waterPhase}`;
        for (const t of this.waterTiles) t.setTexture(key);
      }
    });
  }

  private drawTileOverlays(): void {
    const g = this.add.graphics().setDepth(2);
    for (let y = 0; y < this.map.h; y++) {
      for (let x = 0; x < this.map.w; x++) {
        const t = this.map.get(x, y);
        const wx = x * TILE;
        const wy = y * TILE;
        if (t === TileType.Water) {
          this.drawWaterEdge(g, x, y, wx, wy);
        } else if (t === TileType.Dirt) {
          this.drawRoadEdge(g, x, y, wx, wy);
        } else if (t === TileType.Forest) {
          g.fillStyle(0x000000, 0.08);
          g.fillRect(wx, wy + TILE - 4, TILE, 4);
        }
      }
    }
  }

  private drawWaterEdge(g: Phaser.GameObjects.Graphics, tx: number, ty: number, wx: number, wy: number): void {
    const isWater = (x: number, y: number) => this.map.inBounds(x, y) && this.map.get(x, y) === TileType.Water;
    g.fillStyle(0x12120c, 0.34);
    g.lineStyle(1, 0xa7c8c2, 0.32);
    if (!isWater(tx, ty - 1)) { g.fillRect(wx, wy, TILE, 3); g.lineBetween(wx + 2, wy + 3, wx + TILE - 2, wy + 3); }
    if (!isWater(tx, ty + 1)) { g.fillRect(wx, wy + TILE - 3, TILE, 3); g.lineBetween(wx + 2, wy + TILE - 4, wx + TILE - 2, wy + TILE - 4); }
    if (!isWater(tx - 1, ty)) { g.fillRect(wx, wy, 3, TILE); g.lineBetween(wx + 3, wy + 2, wx + 3, wy + TILE - 2); }
    if (!isWater(tx + 1, ty)) { g.fillRect(wx + TILE - 3, wy, 3, TILE); g.lineBetween(wx + TILE - 4, wy + 2, wx + TILE - 4, wy + TILE - 2); }
  }

  private drawRoadEdge(g: Phaser.GameObjects.Graphics, tx: number, ty: number, wx: number, wy: number): void {
    const isRoad = (x: number, y: number) => this.map.inBounds(x, y) && this.map.get(x, y) === TileType.Dirt;
    g.lineStyle(2, 0x2c2116, 0.22);
    if (!isRoad(tx, ty - 1)) g.lineBetween(wx, wy + 1, wx + TILE, wy + 1);
    if (!isRoad(tx, ty + 1)) g.lineBetween(wx, wy + TILE - 2, wx + TILE, wy + TILE - 2);
    if (!isRoad(tx - 1, ty)) g.lineBetween(wx + 1, wy, wx + 1, wy + TILE);
    if (!isRoad(tx + 1, ty)) g.lineBetween(wx + TILE - 2, wy, wx + TILE - 2, wy + TILE);
  }

  private spawnInitial(): void {
    const pb = this.layout.playerBase;
    const ab = this.layout.aiBase;

    const pth = this.spawnBuilding(pb.tx - 1, pb.ty - 1, 'townhall', SIDE.player, this.playerRace, true);
    const ath = this.spawnBuilding(ab.tx - 1, ab.ty - 1, 'townhall', SIDE.ai, this.aiRace, true);

    for (let i = 0; i < 4; i++) this.spawnUnit(pth.x - 66 + i * 28, pth.y + 76, 'worker', SIDE.player, this.playerRace);
    for (let i = 0; i < 4; i++) this.spawnUnit(ath.x - 66 + i * 28, ath.y + 76, 'worker', SIDE.ai, this.aiRace);

    for (const m of this.layout.goldMines) {
      const node = new ResourceNode(this, m.tx - 1, m.ty - 1, 'gold');
      for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) this.map.setWalkable(m.tx - 1 + dx, m.ty - 1 + dy, false);
      this.resources.push(node);
    }
    for (const t of this.layout.trees) this.resources.push(new ResourceNode(this, t.tx, t.ty, 'lumber'));
  }

  spawnUnit(x: number, y: number, kind: UnitKind, side: Side, race: Race): Unit {
    const u = new Unit(this, x, y, kind, side, race);
    this.units.push(u);
    this.economy.addFood(side, u.food);
    return u;
  }

  spawnBuilding(tx: number, ty: number, kind: BuildingKind, side: Side, race: Race, instant = false): Building {
    const b = new Building(this, tx, ty, kind, side, race, instant);
    this.buildings.push(b);
    const def = BUILDING[kind];
    for (let dy = 0; dy < def.size; dy++) {
      for (let dx = 0; dx < def.size; dx++) this.map.setWalkable(tx + dx, ty + dy, false);
    }
    if (instant && (kind === 'townhall' || kind === 'farm')) this.economy.addCap(side, def.food);
    return b;
  }

  private setupInput(): void {
    const kb = this.input.keyboard!;
    this.cursorKeys = kb.createCursorKeys();
    this.wasdKeys = kb.addKeys('W,A,S,D') as any;
    kb.on('keydown-Q', () => this.setAttackMoveMode(true));
    kb.on('keydown-X', () => this.commandStop());
    kb.on('keydown-H', () => this.centerOnTownhall());
    kb.on('keydown-R', () => {
      const first = this.selected[0];
      if (first && (first.unitKind === 'hero_kaelen' || first.unitKind === 'hero_lyra')) {
        this.castSkill(first);
      } else {
        this.restartGame();
      }
    });
    kb.on('keydown-M', () => this.flashMessage(this.audio.toggleMute() ? 'Tắt âm thanh' : 'Bật âm thanh'));
    kb.on('keydown-ESC', () => { this.cancelPlacement(); this.setAttackMoveMode(false); });
    kb.on('keydown-B', () => this.game.events.emit('ui-open-build'));
    kb.on('keydown-E', () => this.tryTrainHotkey('worker'));
    kb.on('keydown-F', () => this.tryTrainHotkey('footman'));
    kb.on('keydown-K', () => this.tryTrainHotkey('knight'));
    kb.on('keydown-C', () => this.tryTrainHotkey('catapult'));

    for (let i = 1; i <= 9; i++) {
      kb.on(`keydown-${i}`, (ev: KeyboardEvent) => {
        if (ev.ctrlKey || ev.metaKey) {
          this.controlGroups[i] = this.selected.filter(u => u.alive);
          this.effects.statusText(this.cameras.main.midPoint.x, this.cameras.main.midPoint.y - 80, `Đã lưu nhóm ${i}`, 0xaaffaa);
        } else this.selectGroup(i);
      });
    }

    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      if (this.isOverUi(p)) return;
      if (p.middleButtonDown()) {
        this.panStart = { x: p.x, y: p.y, sx: this.cameras.main.scrollX, sy: this.cameras.main.scrollY };
        return;
      }
      if (p.leftButtonDown()) {
        if (this.placementKind) { this.tryPlaceBuilding(p); return; }
        if (this.attackMoveMode) { this.commandAttackMoveWorld(p); this.setAttackMoveMode(false); return; }
        this.dragStart = { x: p.worldX, y: p.worldY };
      } else if (p.rightButtonDown()) {
        if (this.placementKind) { this.cancelPlacement(); return; }
        this.commandRightClickWorld(p);
      }
    });

    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      if (this.panStart && !p.middleButtonDown()) this.panStart = null;
      if (!p.leftButtonReleased()) return;
      if (!this.dragStart) return;
      const end = { x: p.worldX, y: p.worldY };
      const dist = Phaser.Math.Distance.Between(this.dragStart.x, this.dragStart.y, end.x, end.y);
      const additive = (p.event as MouseEvent | undefined)?.shiftKey ?? false;
      if (dist < 6) this.clickSelect(end, additive);
      else this.boxSelect(this.dragStart, end, additive);
      this.dragStart = null;
      this.selectionRect.clear();
    });

    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      if (this.panStart) {
        this.cameras.main.scrollX = this.panStart.sx + (this.panStart.x - p.x);
        this.cameras.main.scrollY = this.panStart.sy + (this.panStart.y - p.y);
      }
      if (this.placementKind && this.placementGhost) this.updatePlacementGhost(p.worldX, p.worldY);
      if (this.dragStart && p.leftButtonDown()) this.drawSelectionDrag(p);
      this.updateCursor(p);
    });

    this.input.mouse?.disableContextMenu();
  }

  private updateCursor(p: Phaser.Input.Pointer): void {
    // Position always (cheap)
    this.cursorSprite.setPosition(p.x - 2, p.y - 2);

    // Throttle expensive hit-test to ~90ms
    const now = this.time.now;
    if (now - this.lastCursorCheckMs < 90) return;
    this.lastCursorCheckMs = now;

    let key = 'cursor_default';
    if (this.placementKind) {
      const { tx, ty } = this.tileFromWorld(p.worldX, p.worldY);
      key = this.canPlace(tx, ty, this.placementKind) ? 'cursor_build_ok' : 'cursor_build_no';
    } else if (this.attackMoveMode) {
      key = 'cursor_attack';
    } else if (!this.isOverUi(p)) {
      const hit = this.findEntityAt(p.worldX, p.worldY);
      if (hit) {
        if ((hit instanceof Unit || hit instanceof Building) && hit.side !== SIDE.player && hit.side !== SIDE.neutral) {
          key = 'cursor_attack';
        } else if (hit instanceof ResourceNode && this.selected.some(u => u.isWorker())) {
          key = 'cursor_gather';
        }

        if (!this.placementKind && !this.attackMoveMode) {
          let hoverText = '';
          if (hit instanceof ResourceNode) {
            hoverText = `${hit.resourceType === 'gold' ? 'Mỏ Vàng' : 'Cây Gỗ'} (${hit.amount} còn lại)`;
          } else if (hit instanceof Unit) {
            const label = UNIT[hit.unitKind].labelByRace[hit.race];
            if (hit.side === SIDE.player) {
              hoverText = `${label} (HP: ${Math.round(hit.hp)}/${hit.maxHp})`;
            } else {
              hoverText = `${label} (Kẻ địch - HP: ${Math.round(hit.hp)}/${hit.maxHp})`;
            }
          } else if (hit instanceof Building) {
            const label = BUILDING[hit.buildingKind].labelByRace[hit.race];
            if (hit.side === SIDE.player) {
              hoverText = `${label} (HP: ${Math.round(hit.hp)}/${hit.maxHp})`;
            } else {
              hoverText = `${label} (Kẻ địch - HP: ${Math.round(hit.hp)}/${hit.maxHp})`;
            }
          }
          this.game.events.emit('ui-mode', hoverText);
          this.lastHoveredEntity = hit;
        }
      } else {
        if (!this.placementKind && !this.attackMoveMode && this.lastHoveredEntity) {
          this.game.events.emit('ui-mode', '');
          this.lastHoveredEntity = null;
        }
      }
    }

    if (key !== this.lastCursorKey) {
      this.cursorSprite.setTexture(key);
      this.lastCursorKey = key;
    }
  }

  private isOverUi(p: Phaser.Input.Pointer): boolean {
    return p.y > VIEW_H - 150 || p.x > VIEW_W - 190;
  }

  private tileFromWorld(x: number, y: number): { tx: number; ty: number } {
    return { tx: Math.floor(x / TILE), ty: Math.floor(y / TILE) };
  }

  private clickSelect(pos: { x: number; y: number }, additive: boolean): void {
    const hit = this.findEntityAt(pos.x, pos.y);
    if (!hit) {
      if (!additive) this.clearSelection();
      return;
    }

    if (hit instanceof Unit && hit.side === SIDE.player) {
      const now = this.time.now;
      if (this.lastClick && this.lastClick.kind === hit.unitKind && now - this.lastClick.time < 360) {
        this.selectSameTypeOnScreen(hit.unitKind, additive);
      } else {
        if (!additive) { this.selected = []; this.selectedBuilding = null; }
        this.toggleUnitSelection(hit, additive);
      }
      this.lastClick = { kind: hit.unitKind, time: now };
      this.updateSelectionRings();
      this.audio.play('select');
      return;
    }

    if (hit instanceof Building && hit.side === SIDE.player) {
      if (!additive) this.clearSelection(false);
      this.selected = [];
      this.selectedBuilding = hit;
      this.selectedOther = null;
      this.updateSelectionRings();
      this.audio.play('select');
    } else if (!additive) {
      this.clearSelection();
      if (hit instanceof ResourceNode ||
        ((hit instanceof Unit || hit instanceof Building) && hit.side !== SIDE.player)) {
        this.selectedOther = hit;
        this.updateSelectionRings();
        this.audio.play('select');
      }
    }
  }

  private boxSelect(a: { x: number; y: number }, b: { x: number; y: number }, additive: boolean): void {
    if (!additive) this.clearSelection(false);
    const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
    const y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
    const picked = this.units.filter(u => u.alive && u.side === SIDE.player && u.x >= x1 && u.x <= x2 && u.y >= y1 && u.y <= y2);
    for (const u of picked) if (!this.selected.includes(u)) this.selected.push(u);
    this.selectedBuilding = null;
    if (this.selected.length === 0) {
      const building = this.buildings.find(bld => bld.alive && bld.side === SIDE.player && Math.abs(bld.x - (x1 + x2) / 2) < bld.radius && Math.abs(bld.y - (y1 + y2) / 2) < bld.radius);
      if (building) this.selectedBuilding = building;
    }
    this.updateSelectionRings();
    if (this.selected.length || this.selectedBuilding) this.audio.play('select');
  }

  private selectSameTypeOnScreen(kind: UnitKind, additive: boolean): void {
    const cam = this.cameras.main;
    if (!additive) this.selected = [];
    this.selectedBuilding = null;
    for (const u of this.units) {
      if (!u.alive || u.side !== SIDE.player || u.unitKind !== kind) continue;
      if (!Phaser.Geom.Rectangle.Contains(cam.worldView, u.x, u.y)) continue;
      if (!this.selected.includes(u)) this.selected.push(u);
    }
  }

  private toggleUnitSelection(u: Unit, additive: boolean): void {
    if (!additive) {
      this.selected = [u];
      this.selectedBuilding = null;
      return;
    }
    const idx = this.selected.indexOf(u);
    if (idx >= 0) this.selected.splice(idx, 1);
    else this.selected.push(u);
    this.selectedBuilding = null;
  }

  private drawSelectionDrag(p: Phaser.Input.Pointer): void {
    this.selectionRect.clear();
    this.selectionRect.lineStyle(1.5, 0x66ff66, 1);
    const cam = this.cameras.main;
    const sx = this.dragStart!.x - cam.scrollX;
    const sy = this.dragStart!.y - cam.scrollY;
    const ex = p.worldX - cam.scrollX;
    const ey = p.worldY - cam.scrollY;
    this.selectionRect.strokeRect(Math.min(sx, ex), Math.min(sy, ey), Math.abs(ex - sx), Math.abs(ey - sy));
  }

  private findEntityAt(x: number, y: number): IEntity | null {
    for (const u of this.units) {
      if (u.alive && u.sprite.visible && Phaser.Math.Distance.Between(x, y, u.x, u.y) <= u.radius + 5) return u;
    }
    for (const b of this.buildings) {
      if (b.alive && b.sprite.visible && Math.abs(x - b.x) <= b.radius && Math.abs(y - b.y) <= b.radius) return b;
    }
    for (const r of this.resources) {
      if (r.alive && r.sprite.visible && Math.abs(x - r.x) <= r.radius && Math.abs(y - r.y) <= r.radius) return r;
    }
    return null;
  }

  clearSelection(emit = true): void {
    this.selected = [];
    this.selectedBuilding = null;
    this.selectedOther = null;
    this.updateSelectionRings(emit);
  }

  selectGroup(i: number): void {
    const g = this.controlGroups[i];
    if (!g) return;
    this.selected = g.filter(u => u.alive);
    this.selectedBuilding = null;
    this.updateSelectionRings();
    this.audio.play('select');
  }

  private updateSelectionRings(emit = true): void {
    for (const r of this.selectionRings) r.destroy();
    this.selectionRings = [];
    if (this.buildingSelectionRing) { this.buildingSelectionRing.destroy(); this.buildingSelectionRing = null; }
    for (const u of this.selected) {
      const ringKey = u.unitKind === 'catapult' ? 'ring_select_l'
        : u.unitKind === 'knight' ? 'ring_select_m'
          : 'ring_select_s';
      const r = this.add.sprite(u.x, u.y, ringKey).setDepth(29);
      r.setData('follow', u);
      r.setTint(RACE_COLOR[u.race]);
      this.tweens.add({
        targets: r,
        scale: { from: 0.9, to: 1.1 },
        alpha: { from: 0.7, to: 1 },
        duration: 720,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut'
      });
      this.tweens.add({
        targets: r,
        rotation: Math.PI * 2,
        duration: 7000,
        repeat: -1
      });
      this.selectionRings.push(r);
    }
    if (this.selectedBuilding) {
      const b = this.selectedBuilding;
      const ring = this.add.sprite(b.x, b.y, 'ring48').setDepth(29);
      ring.setDisplaySize(b.radius * 2 + 10, b.radius * 2 + 10);
      this.tweens.add({
        targets: ring,
        alpha: { from: 0.7, to: 1 },
        duration: 500,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut'
      });
      this.buildingSelectionRing = ring;
    } else if (this.selectedOther) {
      const b = this.selectedOther;
      const ring = this.add.sprite(b.x, b.y, 'ring48').setDepth(29);
      const radius = b.radius || 16;
      ring.setDisplaySize(radius * 2 + 10, radius * 2 + 10);
      const color = (b instanceof ResourceNode) ? 0xffd36a : 0xd24a3a;
      ring.setTint(color);
      this.tweens.add({
        targets: ring,
        alpha: { from: 0.7, to: 1 },
        duration: 500,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut'
      });
      this.buildingSelectionRing = ring;
    }
    this.drawRally();
    if (emit) this.game.events.emit('selection-changed', { units: this.selected, building: this.selectedBuilding });
  }

  private commandRightClickWorld(p: Phaser.Input.Pointer): void {
    if (this.selectedBuilding) {
      if (this.selectedBuilding.completed) {
        this.selectedBuilding.rally = { x: p.worldX, y: p.worldY };
        this.effects.commandMarker(p.worldX, p.worldY, 0xffffff, 'rally', 'Tập kết');
        this.audio.play('move');
        this.drawRally();
      }
      return;
    }
    if (this.selected.length === 0) return;
    const hit = this.findEntityAt(p.worldX, p.worldY);
    if (hit instanceof Unit && hit.side !== SIDE.player) {
      for (const u of this.selected) this.orderAttack(u, hit);
      this.effects.targetMarker(hit, 0xff4444, 'Tấn công');
      this.audio.play('attack');
    } else if (hit instanceof Building && hit.side !== SIDE.player) {
      for (const u of this.selected) this.orderAttackBuilding(u, hit);
      this.effects.targetMarker(hit, 0xff4444, 'Tấn công');
      this.audio.play('attack');
    } else if (hit instanceof ResourceNode) {
      const workers = this.selected.filter(u => u.isWorker());
      if (workers.length) {
        for (const u of workers) this.orderGather(u, hit);
        this.effects.targetMarker(hit, 0xffd84a, hit.resourceType === 'gold' ? 'Vàng' : 'Gỗ');
        this.audio.play('move');
      } else this.commandMoveTo(p.worldX, p.worldY);
    } else if (hit instanceof Building && hit.side === SIDE.player && !hit.completed) {
      const workers = this.selected.filter(u => u.isWorker());
      if (workers.length) {
        for (const u of workers) this.orderBuild(u, hit);
        this.effects.targetMarker(hit, 0x88ff88, 'Xây dựng');
        this.audio.play('move');
      } else {
        this.commandMoveTo(p.worldX, p.worldY);
      }
    } else if (hit instanceof Building && hit.side === SIDE.player && hit.completed && hit.buildingKind === 'townhall') {
      let returned = false;
      for (const u of this.selected) if (u.isWorker() && u.cargo) { this.orderReturnCargo(u, hit); returned = true; }
      if (returned) {
        this.effects.targetMarker(hit, 0x66ddff, 'Giao tài nguyên');
        this.audio.play('move');
      } else this.commandMoveTo(p.worldX, p.worldY);
    } else {
      this.commandMoveTo(p.worldX, p.worldY);
    }
  }

  private commandMoveTo(x: number, y: number): void {
    this.orderMoveGroup(x, y);
    this.effects.commandMarker(x, y, 0x66ff66, 'move', 'Di chuyển');
    this.audio.play('move');
  }

  private commandAttackMoveWorld(p: Phaser.Input.Pointer): void {
    const slots = formationSlots(this.selected, { x: p.worldX, y: p.worldY }, 34);
    this.selected.forEach((u, i) => {
      if (!u.canAttack()) { this.orderMove(u, slots[i].x, slots[i].y); return; }
      u.clearOrders();
      u.state = 'attack_move';
      u.attackMoveTo = slots[i];
      this.repath(u, slots[i].x, slots[i].y);
    });
    this.effects.commandMarker(p.worldX, p.worldY, 0xff9944, 'attack', 'Tấn công');
    this.audio.play('attack');
  }

  private commandStop(): void {
    for (const u of this.selected) u.clearOrders();
    this.setAttackMoveMode(false);
    this.audio.play('move', 0.5);
  }

  private centerOnTownhall(): void {
    const th = this.buildings.find(b => b.alive && b.side === SIDE.player && b.buildingKind === 'townhall');
    if (th) this.cameras.main.centerOn(th.x, th.y);
  }

  private restartGame(): void {
    this.scene.stop('UIScene');
    this.scene.restart({ playerRace: this.playerRace, difficulty: this.difficulty, seed: Math.floor(Math.random() * 100000) });
  }

  private setAttackMoveMode(v: boolean): void {
    this.attackMoveMode = v;
    this.game.events.emit('ui-mode', v ? 'Tấn công-Di chuyển: Click chuột trái vào đất hoặc mục tiêu' : '');
    if (v) this.effects.statusText(this.cameras.main.midPoint.x, this.cameras.main.midPoint.y - 100, 'Tấn công-Di chuyển', 0xffaa66);
  }

  private orderMoveGroup(x: number, y: number): void {
    const slots = formationSlots(this.selected, { x, y }, 32);
    this.selected.forEach((u, i) => this.orderMove(u, slots[i].x, slots[i].y));
  }

  orderMove(u: Unit, x: number, y: number): void {
    u.clearOrders();
    u.state = 'move';
    this.repath(u, x, y);
  }

  orderAttack(u: Unit, target: Unit): void {
    if (!u.canAttack()) return;
    u.clearOrders();
    u.state = 'attack';
    u.targetUnit = target;
  }

  orderAttackBuilding(u: Unit, target: Building): void {
    if (!u.canAttack()) return;
    u.clearOrders();
    u.state = 'attack';
    u.targetBuilding = target;
  }

  orderGather(u: Unit, node: ResourceNode): void {
    u.clearOrders();
    u.state = 'gather';
    u.targetResource = node;
  }

  orderReturnCargo(u: Unit, hall: Building): void {
    u.returnTo = hall;
    u.state = 'return_cargo';
    this.repath(u, hall.x, hall.y);
  }

  orderBuild(u: Unit, site: Building): void {
    u.clearOrders();
    u.state = 'build';
    u.targetBuilding = site;
    this.repath(u, site.x, site.y);
  }

  repath(u: Unit, wx: number, wy: number): void {
    const s = this.tileFromWorld(u.x, u.y);
    const g = this.tileFromWorld(wx, wy);
    const path = findPath(this.map, s.tx, s.ty, g.tx, g.ty);
    const wp = path.map(p => ({ x: p.tx * TILE + TILE / 2, y: p.ty * TILE + TILE / 2 }));
    u.setPath(wp);
    u.pathDest = wp.length > 0 ? wp[wp.length - 1] : { x: wx, y: wy };
    u.pathRepathMs = 0;
  }

  beginPlacement(kind: BuildingKind): void {
    if (kind === 'legacy_shrine') {
      const existing = this.buildings.some(b => b.alive && b.side === SIDE.player && b.buildingKind === 'legacy_shrine');
      if (existing) {
        this.flashMessage('Bạn đã có Legacy Shrine!');
        this.audio.play('error');
        return;
      }
    }
    if (!this.economy.canAfford(SIDE.player, BUILDING[kind].cost.gold, BUILDING[kind].cost.lumber)) {
      this.flashMessage('Không đủ tài nguyên');
      this.audio.play('error');
      return;
    }
    const hasWorker = this.selected.some(u => u.isWorker());
    if (!hasWorker) { this.flashMessage('Cần dân phu'); this.audio.play('error'); return; }
    this.cancelPlacement();
    this.placementKind = kind;
    this.placementGhost = this.add.sprite(0, 0, `building_${kind}_${this.playerRace}`).setAlpha(0.72).setDepth(500);
    this.game.events.emit('ui-mode', `Xây dựng: ${BUILDING[kind].labelByRace[this.playerRace]}`);
  }

  cancelPlacement(): void {
    if (this.placementGhost) this.placementGhost.destroy();
    this.placementGhost = null;
    this.placementKind = null;
    this.footprint?.clear();
    this.game.events.emit('ui-mode', this.attackMoveMode ? 'Атака-движение: ЛКМ по земле или цели' : '');
  }

  canPlace(tx: number, ty: number, kind: BuildingKind): boolean {
    const size = BUILDING[kind].size;
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        if (!this.map.inBounds(tx + dx, ty + dy)) return false;
        if (!this.map.isWalkable(tx + dx, ty + dy)) return false;
      }
    }
    return true;
  }

  tryPlaceBuilding(p: Phaser.Input.Pointer): void {
    if (!this.placementKind) return;
    const { tx, ty } = this.tileFromWorld(p.worldX, p.worldY);
    if (!this.canPlace(tx, ty, this.placementKind)) { this.flashMessage('Không thể xây ở đây'); this.audio.play('error'); return; }
    const def = BUILDING[this.placementKind];
    if (!this.economy.spend(SIDE.player, def.cost.gold, def.cost.lumber)) return;
    const site = this.spawnBuilding(tx, ty, this.placementKind, SIDE.player, this.playerRace, false);
    const worker = this.selected.find(u => u.isWorker())!;
    this.orderBuild(worker, site);
    this.effects.commandMarker(site.x, site.y, 0x88ff88, 'build', 'Xây dựng');
    this.audio.play('build');
    this.cancelPlacement();
  }

  private updatePlacementGhost(wx: number, wy: number): void {
    if (!this.placementKind || !this.placementGhost) return;
    const { tx, ty } = this.tileFromWorld(wx, wy);
    const size = BUILDING[this.placementKind].size;
    this.placementGhost.setPosition(tx * TILE + (size * TILE) / 2, ty * TILE + (size * TILE) / 2);
    const ok = this.canPlace(tx, ty, this.placementKind);
    this.placementGhost.setTint(ok ? COLORS.ghostOk : COLORS.ghostBad);
    this.placementGhost.setAlpha(ok ? 0.78 : 0.54);
    this.drawFootprint(tx, ty, size, ok);
  }

  private drawFootprint(tx: number, ty: number, size: number, ok: boolean): void {
    this.footprint.clear();
    this.footprint.lineStyle(1, ok ? COLORS.ghostOk : COLORS.ghostBad, 0.95);
    this.footprint.fillStyle(ok ? COLORS.ghostOk : COLORS.ghostBad, 0.18);
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        this.footprint.fillRect((tx + dx) * TILE, (ty + dy) * TILE, TILE, TILE);
        this.footprint.strokeRect((tx + dx) * TILE + 1, (ty + dy) * TILE + 1, TILE - 2, TILE - 2);
      }
    }
  }

  requestTrain(kind: UnitKind): void {
    const b = this.selectedBuilding;
    if (!b || b.side !== SIDE.player || !b.completed) return;
    const producer = UNIT[kind].producer as BuildingKind;
    if (b.buildingKind !== producer) { this.flashMessage('Công trình này không tạo ra đơn vị này'); this.audio.play('error'); return; }
    const requires = UNIT[kind].requires as BuildingKind | undefined;
    if (requires && !this.buildings.some(x => x.alive && x.completed && x.side === SIDE.player && x.buildingKind === requires)) {
      this.flashMessage(`Cần công trình: ${BUILDING[requires].labelByRace[this.playerRace]}`);
      this.audio.play('error');
      return;
    }
    const def = UNIT[kind];
    if (kind === 'hero_kaelen' || kind === 'hero_lyra') {
      const existingUnit = this.units.some(u => u.alive && u.side === SIDE.player && u.unitKind === kind);
      const existingQueue = this.buildings.some(bld => bld.alive && bld.side === SIDE.player && bld.queue.some(q => q.kind === kind));
      const isDead = this.deadHeroes && this.deadHeroes.some(h => h.kind === kind);
      if (existingUnit || existingQueue || isDead) {
        this.flashMessage('Anh Hùng này đã tồn tại hoặc đang hồi sinh!');
        this.audio.play('error');
        return;
      }
    }
    if (b.queue.length >= 5) { this.flashMessage('Hàng chờ đã đầy'); this.audio.play('error'); return; }
    if (!this.economy.canAfford(SIDE.player, def.cost.gold, def.cost.lumber)) { this.flashMessage('Không đủ tài nguyên'); this.audio.play('error'); return; }
    if (!this.economy.hasFoodRoom(SIDE.player, def.food)) { this.flashMessage('Cần thêm dân số'); this.audio.play('error'); return; }
    this.economy.spend(SIDE.player, def.cost.gold, def.cost.lumber);
    b.enqueue(kind);
    this.audio.play('train');
    this.game.events.emit('selection-changed', { units: this.selected, building: this.selectedBuilding });
  }

  private tryTrainHotkey(kind: UnitKind): void {
    if (!this.selectedBuilding) return;
    this.requestTrain(kind);
  }

  update(_t: number, dt: number): void {
    if (this.gameOver) return;
    this.updateCamera(dt);
    this.effects.ambientViewportTick(dt, this.cameras.main.worldView);
    this.updateUnits(dt);
    this.applySeparation(dt);
    this.updateBuildings(dt);
    this.updateProjectiles(dt);
    this.updateSelectionRingsFollow();
    this.drawRally();
    this.updateHeroRespawn(dt);
    this.lastCombatTickMs += dt;
    if (this.lastCombatTickMs >= 200) { this.combatTick(); this.lastCombatTickMs = 0; }
    this.lastFogTickMs += dt;
    if (this.lastFogTickMs >= FOG.updateMs) { this.updateFog(); this.lastFogTickMs = 0; }
    this.lastAITickMs += dt;
    if (this.lastAITickMs >= DIFFICULTY[this.difficulty].aiDelayMs) {
      runAI(this, this.aiState, this.difficulty);
      this.lastAITickMs = 0;
    }
    this.checkVictory();
    this.pruneDead();
  }

  private updateSelectionRingsFollow(): void {
    for (const r of this.selectionRings) {
      const u = r.getData('follow') as Unit;
      if (!u || !u.alive) { r.destroy(); continue; }
      r.setPosition(u.x, u.y);
    }
    this.selectionRings = this.selectionRings.filter(r => r.active);
    if (this.buildingSelectionRing && this.selectedBuilding && !this.selectedBuilding.alive) {
      this.buildingSelectionRing.destroy();
      this.buildingSelectionRing = null;
      this.selectedBuilding = null;
      this.game.events.emit('selection-changed', { units: this.selected, building: this.selectedBuilding });
    }
    if (this.buildingSelectionRing && this.selectedBuilding) this.buildingSelectionRing.setPosition(this.selectedBuilding.x, this.selectedBuilding.y);
  }

  private updateCamera(dt: number): void {
    const cam = this.cameras.main;
    const speed = (CAMERA_SPEED * dt) / 1000;
    let dx = 0, dy = 0;
    if (this.cursorKeys.up?.isDown || this.wasdKeys.W.isDown) dy -= 1;
    if (this.cursorKeys.down?.isDown || this.wasdKeys.S.isDown) dy += 1;
    if (this.cursorKeys.left?.isDown || this.wasdKeys.A.isDown) dx -= 1;
    if (this.cursorKeys.right?.isDown || this.wasdKeys.D.isDown) dx += 1;

    const p = this.input.activePointer;
    if (p && !p.isDown) {
      if (p.x < EDGE_SCROLL_PX) dx -= 1;
      if (p.x > VIEW_W - EDGE_SCROLL_PX) dx += 1;
      if (p.y < EDGE_SCROLL_PX) dy -= 1;
      if (p.y > VIEW_H - EDGE_SCROLL_PX) dy += 1;
    }
    const len = Math.hypot(dx, dy) || 1;
    const targetX = dx ? (dx / len) * speed : 0;
    const targetY = dy ? (dy / len) * speed : 0;
    this.cameraVel.x = Phaser.Math.Linear(this.cameraVel.x * FEEL.cameraFriction, targetX, FEEL.cameraSmoothing);
    this.cameraVel.y = Phaser.Math.Linear(this.cameraVel.y * FEEL.cameraFriction, targetY, FEEL.cameraSmoothing);
    if (Math.abs(this.cameraVel.x) < 0.01) this.cameraVel.x = 0;
    if (Math.abs(this.cameraVel.y) < 0.01) this.cameraVel.y = 0;
    cam.scrollX = Phaser.Math.Clamp(cam.scrollX + this.cameraVel.x, 0, WORLD_W - cam.width);
    cam.scrollY = Phaser.Math.Clamp(cam.scrollY + this.cameraVel.y, 0, WORLD_H - cam.height);
  }

  private updateUnits(dt: number): void {
    this.applyHeroAuras();
    for (const u of this.units) {
      if (!u.alive) continue;
      this.updateUnit(u, dt);
      u.update();
    }
  }

  private updateUnit(u: Unit, dt: number): void {
    u.pathRepathMs += dt;
    if (u.unitKind === 'hero_kaelen' || u.unitKind === 'hero_lyra') this.tryAutoCast(u);
    
    if (u.isWorker() && (u.state === 'gather' || u.state === 'return_cargo' || u.state === 'build')) {
      const d = Phaser.Math.Distance.Between(u.x, u.y, (u as any).lastStuckX || 0, (u as any).lastStuckY || 0);
      if (d < 2) {
        (u as any).stuckTimerMs = ((u as any).stuckTimerMs || 0) + dt;
        if ((u as any).stuckTimerMs > 1500) {
          let destX = u.x, destY = u.y;
          if (u.state === 'gather' && u.targetResource) { destX = u.targetResource.x; destY = u.targetResource.y; }
          else if (u.state === 'return_cargo' && u.returnTo) { destX = u.returnTo.x; destY = u.returnTo.y; }
          else if (u.state === 'build' && u.targetBuilding) { destX = u.targetBuilding.x; destY = u.targetBuilding.y; }
          
          const dx = destX - u.x, dy = destY - u.y;
          const distDest = Math.hypot(dx, dy) || 1;
          const nx = u.x + (dx / distDest) * 16, ny = u.y + (dy / distDest) * 16;
          const tile = this.map.worldToTile(nx, ny);
          if (this.map.isWalkable(tile.tx, tile.ty)) {
            u.x = nx; u.y = ny;
          } else {
            const startTile = this.map.worldToTile(u.x, u.y);
            const fallback = { tx: startTile.tx + Math.round((Math.random() - 0.5) * 4), ty: startTile.ty + Math.round((Math.random() - 0.5) * 4) };
            if (this.map.isWalkable(fallback.tx, fallback.ty)) {
              const wp = this.map.tileToWorld(fallback.tx, fallback.ty);
              u.x = wp.x; u.y = wp.y;
            }
          }
          (u as any).stuckTimerMs = 0;
          if (u.state === 'gather' && u.targetResource) this.repath(u, u.targetResource.x, u.targetResource.y);
          else if (u.state === 'return_cargo' && u.returnTo) this.repath(u, u.returnTo.x, u.returnTo.y);
          else if (u.state === 'build' && u.targetBuilding) this.repath(u, u.targetBuilding.x, u.targetBuilding.y);
        }
      } else {
        (u as any).stuckTimerMs = 0;
        (u as any).lastStuckX = u.x;
        (u as any).lastStuckY = u.y;
      }
    }

    switch (u.state) {
      case 'idle': this.tickIdle(u); break;
      case 'move': this.tickMove(u, dt); break;
      case 'attack_move': this.tickAttackMove(u, dt); break;
      case 'attack': this.tickAttack(u, dt); break;
      case 'gather': this.tickGather(u, dt); break;
      case 'return_cargo': this.tickReturnCargo(u, dt); break;
      case 'build': this.tickBuild(u, dt); break;
    }
  }

  private tickIdle(u: Unit): void {
    if (!u.canAttack()) return;
    const target = this.acquireTarget(u, u.sight * TILE);
    if (target) this.assignAttackTarget(u, target);
  }

  private tickMove(u: Unit, dt: number): void {
    if (!this.stepPath(u, dt)) u.state = 'idle';
  }

  private tickAttackMove(u: Unit, dt: number): void {
    const tgt = this.acquireTarget(u, u.sight * TILE);
    if (tgt) { this.assignAttackTarget(u, tgt); return; }
    if (!this.stepPath(u, dt)) {
      u.state = 'idle';
      u.attackMoveTo = null;
    }
  }

  private tickAttack(u: Unit, dt: number): void {
    let tgt: IEntity | null = u.targetUnit && u.targetUnit.alive ? u.targetUnit : null;
    if (!tgt) tgt = u.targetBuilding && u.targetBuilding.alive ? u.targetBuilding : null;
    if (!tgt) {
      if (u.attackMoveTo) { u.state = 'attack_move'; this.repath(u, u.attackMoveTo.x, u.attackMoveTo.y); return; }
      u.state = 'idle'; u.targetUnit = null; u.targetBuilding = null; return;
    }
    const dist = Phaser.Math.Distance.Between(u.x, u.y, tgt.x, tgt.y);
    const effectiveRange = u.range + tgt.radius + u.radius + (tgt.kind === 'building' ? TILE * 0.65 : 0);
    if (dist > effectiveRange) {
      if (u.pathRepathMs > 500) this.repath(u, tgt.x, tgt.y);
      this.stepPath(u, dt);
      return;
    }
    const now = this.time.now;
    if (now - u.lastAttack >= u.cooldown) {
      u.lastAttack = now;
      const bonus = tgt.kind === 'building' ? UNIT[u.unitKind].bonusVsBuilding ?? 0 : 0;
      const damage = u.atk + bonus;

      u.playAttackSwing();

      if (u.isRanged()) this.spawnProjectile(u, tgt, damage, UNIT[u.unitKind].splashRadius ?? 0);
      else {
        this.dealDamage(tgt, damage, u);
        if (u.unitKind === 'hero_kaelen') {
          this.applyBurn(tgt, 2, 3, u);
        }
      }
      if (tgt.kind === 'unit' && tgt.alive) {
        const vic = tgt as Unit;
        if (vic.canAttack() && !vic.targetUnit && !vic.targetBuilding) this.assignAttackTarget(vic, u);
      }
    }
  }

  private tickGather(u: Unit, dt: number): void {
    const node = u.targetResource;
    if (!node || !node.alive) {
      if (u.cargo) { this.returnToNearestHall(u); return; }
      const newNode = this.findNearestResource(u, node ? node.resourceType : 'gold');
      if (newNode) u.targetResource = newNode;
      else u.state = 'idle';
      return;
    }
    const dist = Phaser.Math.Distance.Between(u.x, u.y, node.x, node.y);
    const reach = node.radius + u.radius + TILE * 1.5;
    if (dist > reach) {
      if (u.pathRepathMs > 500) this.repath(u, node.x, node.y);
      this.stepPath(u, dt);
      return;
    }
    u.path = [];
    const prevGather = u.gatherAccum;
    u.gatherAccum += dt * u.gatherSpeed;
    if (Math.floor(prevGather / FEEL.gatherWorkPulseMs) !== Math.floor(u.gatherAccum / FEEL.gatherWorkPulseMs)) {
      u.playWorkSwing('gather');
      if (u.side === SIDE.player && node.sprite.visible) {
        this.effects.gatherImpact(node.x, node.y, node.resourceType);
        this.audio.play('gather', 0.28, u.x);
      }
    }
    if (u.gatherAccum >= RESOURCE.gatherTime) {
      u.gatherAccum = 0;
      const n = node.harvest(RESOURCE.workerCarry);
      if (!node.alive && node.resourceType === 'lumber') this.map.setWalkable(node.tx, node.ty, true);
      if (n > 0) {
        u.cargo = { type: node.resourceType, amount: n };
        if (u.side === SIDE.player) {
          this.effects.resourceText(u.x, u.y, `+${n}`, node.resourceType);
          this.effects.gatherImpact(u.x, u.y, node.resourceType);
        }
        this.returnToNearestHall(u);
      }
    }
  }

  private tickReturnCargo(u: Unit, dt: number): void {
    if (!u.cargo) { u.state = 'idle'; return; }
    let hall = u.returnTo && u.returnTo.alive ? u.returnTo : null;
    if (!hall) hall = this.findNearestHall(u);
    if (!hall) { u.state = 'idle'; return; }
    const dist = Phaser.Math.Distance.Between(u.x, u.y, hall.x, hall.y);
    if (dist > hall.radius + u.radius + TILE * 1.5) {
      if (u.pathRepathMs > 500) this.repath(u, hall.x, hall.y);
      this.stepPath(u, dt);
      return;
    }
    this.economy.deposit(u.side, u.cargo.type, Math.round(u.cargo.amount * (u.side === SIDE.ai ? DIFFICULTY[this.difficulty].incomeBias : 1)));
    if (u.side === SIDE.player) {
      this.effects.resourceText(hall.x, hall.y, `+${u.cargo.amount} ${u.cargo.type === 'gold' ? 'Vàng' : 'Gỗ'}`, u.cargo.type);
      this.audio.play('deposit', 0.45);
    }
    const lastType = u.cargo.type;
    const lastNode = u.targetResource;
    u.cargo = null;
    u.returnTo = null;
    if (lastNode && lastNode.alive) u.state = 'gather';
    else {
      const t = this.findNearestResource(u, lastType);
      if (t) { u.targetResource = t; u.state = 'gather'; }
      else u.state = 'idle';
    }
  }

  private tickBuild(u: Unit, dt: number): void {
    const site = u.targetBuilding;
    if (!site || !site.alive) { u.state = 'idle'; u.targetBuilding = null; return; }
    if (site.completed) { u.state = 'idle'; u.targetBuilding = null; return; }
    const dist = Phaser.Math.Distance.Between(u.x, u.y, site.x, site.y);
    if (dist > site.radius + u.radius + TILE * 1.5) {
      if (u.pathRepathMs > 500) this.repath(u, site.x, site.y);
      this.stepPath(u, dt);
      return;
    }
    u.path = [];
    const prevBuild = site.buildProgress;
    const done = site.addBuildProgress(dt);
    if (Math.floor(prevBuild / FEEL.buildWorkPulseMs) !== Math.floor(site.buildProgress / FEEL.buildWorkPulseMs)) {
      u.playWorkSwing('build');
      if (site.sprite.visible) this.effects.buildProgressPulse(site.x, site.y, site.radius);
    }
    if (done) {
      const def = BUILDING[site.buildingKind];
      if (site.buildingKind === 'townhall' || site.buildingKind === 'farm') this.economy.addCap(site.side, def.food);
      this.effects.buildingComplete(site.x, site.y, RACE_COLOR[site.race]);
      if (site.side === SIDE.player) this.audio.play('build');
      u.state = 'idle'; u.targetBuilding = null;
    }
  }

  private stepPath(u: Unit, dt: number): boolean {
    if (u.path.length === 0) return false;
    const step = (u.speed * dt) / 1000;
    const next = u.path[0];
    const dx = next.x - u.x;
    const dy = next.y - u.y;
    const d = Math.hypot(dx, dy);
    if (d <= step) {
      u.x = next.x; u.y = next.y;
      u.path.shift();
    } else {
      u.x += (dx / d) * step;
      u.y += (dy / d) * step;
    }
    return true;
  }

  private applySeparation(dt: number): void {
    const strength = Math.min(1, dt / 16.67) * 1.4;
    for (let i = 0; i < this.units.length; i++) {
      const a = this.units[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.units.length; j++) {
        const b = this.units[j];
        if (!b.alive || b.side !== a.side) continue;
        const min = a.radius + b.radius + 4;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d <= 0.01 || d >= min) continue;
        const push = ((min - d) / 2) * strength;
        const nx = dx / d, ny = dy / d;
        this.tryNudge(a, -nx * push, -ny * push);
        this.tryNudge(b, nx * push, ny * push);
      }
    }
  }

  private tryNudge(u: Unit, dx: number, dy: number): void {
    const nx = Phaser.Math.Clamp(u.x + dx, 0, WORLD_W - 1);
    const ny = Phaser.Math.Clamp(u.y + dy, 0, WORLD_H - 1);
    const t = this.map.worldToTile(nx, ny);
    if (!this.map.isWalkable(t.tx, t.ty)) return;
    u.x = nx; u.y = ny;
  }

  private acquireTarget(u: Unit, range: number): IEntity | null {
    let best: IEntity | null = null;
    let bestD = Infinity;
    for (const o of this.units) {
      if (!o.alive || o.side === u.side || o.side === SIDE.neutral) continue;
      const d = Phaser.Math.Distance.Between(u.x, u.y, o.x, o.y);
      if (d < range && d < bestD) { best = o; bestD = d; }
    }
    for (const b of this.buildings) {
      if (!b.alive || b.side === u.side) continue;
      const d = Phaser.Math.Distance.Between(u.x, u.y, b.x, b.y);
      if (d < range && d < bestD) { best = b; bestD = d; }
    }
    return best;
  }

  private assignAttackTarget(u: Unit, target: IEntity): void {
    u.state = 'attack';
    u.targetUnit = target instanceof Unit ? target : null;
    u.targetBuilding = target instanceof Building ? target : null;
  }

  findNearestResource(u: Unit, type: 'gold' | 'lumber'): ResourceNode | null {
    let best: ResourceNode | null = null;
    let bestD = Infinity;
    for (const r of this.resources) {
      if (!r.alive || r.resourceType !== type) continue;
      const d = Phaser.Math.Distance.Between(u.x, u.y, r.x, r.y);
      if (d < bestD) { best = r; bestD = d; }
    }
    return best;
  }

  findNearestHall(u: Unit): Building | null {
    let best: Building | null = null;
    let bestD = Infinity;
    for (const b of this.buildings) {
      if (!b.alive || b.side !== u.side || b.buildingKind !== 'townhall' || !b.completed) continue;
      const d = Phaser.Math.Distance.Between(u.x, u.y, b.x, b.y);
      if (d < bestD) { best = b; bestD = d; }
    }
    return best;
  }

  private returnToNearestHall(u: Unit): void {
    const h = this.findNearestHall(u);
    if (!h) { u.state = 'idle'; return; }
    u.returnTo = h;
    u.state = 'return_cargo';
    this.repath(u, h.x, h.y);
  }

  private updateBuildings(dt: number): void {
    for (const b of this.buildings) {
      if (!b.alive) continue;
      b.update();
      this.tickBuildingAttack(b);
      const produced = b.tickProduction(dt);
      if (produced) this.finishProduction(b, produced);
    }
  }

  private tickBuildingAttack(b: Building): void {
    if (!b.canAttack()) return;
    const target = this.acquireBuildingTarget(b);
    if (!target) return;
    const now = this.time.now;
    if (now - b.lastAttack < b.cooldown) return;
    b.lastAttack = now;
    this.spawnProjectileFromBuilding(b, target);
  }

  private acquireBuildingTarget(b: Building): IEntity | null {
    let best: IEntity | null = null;
    let bestD = Infinity;
    for (const u of this.units) {
      if (!u.alive || u.side === b.side || u.side === SIDE.neutral) continue;
      const d = Phaser.Math.Distance.Between(b.x, b.y, u.x, u.y);
      if (d <= b.range && d < bestD) { best = u; bestD = d; }
    }
    return best;
  }

  private finishProduction(b: Building, produced: UnitKind): void {
    const def = UNIT[produced];
    if (!this.economy.hasFoodRoom(b.side, def.food)) {
      this.refund(b.side, def.cost.gold, def.cost.lumber);
      if (b.side === SIDE.player) this.flashMessage('Sản xuất bị hủy: Thiếu dân số');
      return;
    }
    const spawnPos = this.findSpawnPoint(b);
    if (!spawnPos) {
      this.refund(b.side, def.cost.gold, def.cost.lumber);
      if (b.side === SIDE.player) this.flashMessage('Không có chỗ trống để tạo đơn vị');
      return;
    }
    const u = this.spawnUnit(spawnPos.x, spawnPos.y, produced, b.side, b.race);
    if (produced === 'hero_kaelen' || produced === 'hero_lyra') {
      this.effects.heroSpawn(spawnPos.x, spawnPos.y, produced === 'hero_kaelen' ? 0xff5500 : 0x00ffaa);
    } else {
      this.effects.unitSpawn(spawnPos.x, spawnPos.y, RACE_COLOR[b.race]);
    }
    if (b.side === SIDE.player) this.audio.play('train');
    if (b.rally) this.orderMove(u, b.rally.x, b.rally.y);
  }

  private refund(side: Side, gold: number, lumber: number): void {
    if (gold) this.economy.deposit(side, 'gold', gold);
    if (lumber) this.economy.deposit(side, 'lumber', lumber);
  }

  private findSpawnPoint(b: Building): { x: number; y: number } | null {
    const start = b.centerTile();
    for (let r = b.sizeTiles; r <= b.sizeTiles + 8; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const tx = start.tx + dx, ty = start.ty + dy;
          if (!this.map.isWalkable(tx, ty)) continue;
          const p = this.map.tileToWorld(tx, ty);
          if (this.units.some(u => u.alive && Phaser.Math.Distance.Between(u.x, u.y, p.x, p.y) < u.radius + 16)) continue;
          return p;
        }
      }
    }
    const fallback = nearestReachableWalkable(this.map, start, start, 12);
    return fallback ? this.map.tileToWorld(fallback.tx, fallback.ty) : null;
  }

  private updateProjectiles(dt: number): void {
    for (const p of this.projectiles) {
      p.update(dt);
      const tile = this.map.worldToTile(p.x, p.y);
      p.setVisible(p.side === SIDE.player || this.fog.isVisible(tile.tx, tile.ty));
    }
    this.projectiles = this.projectiles.filter(p => p.alive);
  }

  private spawnProjectile(from: Unit, to: IEntity, damage: number, splashRadius: number): void {
    const key = from.isSiege() ? 'projectile_stone' : 'projectile_arrow';
    this.projectiles.push(new Projectile(this, from.x, from.y, to, from.side, damage, splashRadius, key, from));
  }

  private spawnProjectileFromBuilding(from: Building, to: IEntity): void {
    this.projectiles.push(new Projectile(this, from.x, from.y - from.radius * 0.5, to, from.side, from.attack, 0, 'projectile_tower', from));
  }

  resolveProjectileHit(p: Projectile): void {
    if (!p.target.alive) return;
    const x = p.target.x, y = p.target.y;
    const hitVisible = this.isVisibleEntity(p.target);
    if (p.splashRadius > 0) {
      const targets = this.findSplashTargets(p.target, p.side, p.splashRadius);
      for (const target of targets) {
        const d = Phaser.Math.Distance.Between(x, y, target.x, target.y);
        const falloff = target === p.target ? 1 : Phaser.Math.Clamp(1 - d / (p.splashRadius * 1.25), 0.35, 0.65);
        const bonus = target.kind === 'building' && target === p.target ? UNIT.catapult.bonusVsBuilding : 0;
        this.dealDamage(target, Math.round((p.damage + bonus) * falloff), p.source, hitVisible);
      }
      if (hitVisible) this.effects.explosion(x, y);
    } else {
      this.dealDamage(p.target, p.damage, p.source, hitVisible);
      if (hitVisible) this.effects.projectileImpact(x, y, p.target.kind === 'building', x - p.x, y - p.y);
    }
  }

  private findSplashTargets(primary: IEntity, sourceSide: Side, radius: number): IEntity[] {
    const out: IEntity[] = [primary];
    for (const u of this.units) {
      if (!u.alive || u === primary || u.side === sourceSide || u.side === SIDE.neutral) continue;
      if (Phaser.Math.Distance.Between(primary.x, primary.y, u.x, u.y) <= radius) out.push(u);
    }
    for (const b of this.buildings) {
      if (!b.alive || b === primary || b.side === sourceSide) continue;
      if (Phaser.Math.Distance.Between(primary.x, primary.y, b.x, b.y) <= radius + b.radius * 0.4) out.push(b);
    }
    return out;
  }

  private dealDamage(target: IEntity, amount: number, from?: IEntity, show = true): void {
    if (!target.alive || amount <= 0) return;
    const wasAlive = target.alive;
    const wasBuilding = target.kind === 'building';
    target.takeDamage(amount, from);
    if (show) {
      this.effects.hitFlash(target);
      this.effects.damageText(target.x, target.y, amount, amount >= 30);
      // Melee contact impact — only for melee (not spawned by projectile)
      if (from && from.kind === 'unit' && !(from as Unit).isRanged()) {
        this.effects.meleeImpact(target.x, target.y, wasBuilding, target.x - from.x, target.y - from.y);
      }
      this.audio.play('impact', 0.55, target.x);
    }
    if (from && target.side === SIDE.player && from.side === SIDE.ai) this.reportUnderAttack(target);
    if (wasAlive && !target.alive) {
      if (show) {
        if (wasBuilding) {
          this.effects.buildingDestroyed(target.x, target.y, RACE_COLOR[(target as Building).race]);
        } else {
          this.effects.deathPuff(target.x, target.y, target.side);
        }
        this.audio.play('death', 0.7, target.x);
      }
    }
  }

  private reportUnderAttack(target: IEntity): void {
    if (this.time.now - this.lastUnderAttackMs < 2800) return;
    this.lastUnderAttackMs = this.time.now;
    this.flashMessage('Quân đội của chúng ta đang bị tấn công!');
    this.effects.alertPulse(target.x, target.y);
    this.audio.play('alert');
  }

  private combatTick(): void {
    for (const u of this.units) {
      if (!u.alive || u.state !== 'idle' || !u.canAttack()) continue;
      const t = this.acquireTarget(u, u.sight * TILE * 0.85);
      if (t) this.assignAttackTarget(u, t);
    }
  }

  private updateFog(): void {
    this.fog.dimVisible();
    for (const u of this.units) {
      if (!u.alive || u.side !== SIDE.player) continue;
      const { tx, ty } = this.map.worldToTile(u.x, u.y);
      this.fog.revealCircle(tx, ty, u.sight);
    }
    for (const b of this.buildings) {
      if (!b.alive || b.side !== SIDE.player) continue;
      const c = b.centerTile();
      this.fog.revealCircle(c.tx, c.ty, b.sight);
    }
    this.fog.redraw();
    this.applyVisibility();
  }

  private initialReveal(): void {
    for (const b of this.buildings) {
      if (b.side !== SIDE.player) continue;
      const c = b.centerTile();
      this.fog.revealCircle(c.tx, c.ty, b.sight);
    }
    for (const u of this.units) {
      if (u.side !== SIDE.player) continue;
      const { tx, ty } = this.map.worldToTile(u.x, u.y);
      this.fog.revealCircle(tx, ty, u.sight);
    }
  }

  private applyVisibility(): void {
    for (const u of this.units) {
      const { tx, ty } = this.map.worldToTile(u.x, u.y);
      const visible = u.side === SIDE.player || this.fog.isVisible(tx, ty);
      u.sprite.setVisible(visible);
      u.hb.setVisible(visible);
    }
    for (const b of this.buildings) {
      const c = b.centerTile();
      const explored = b.side === SIDE.player || this.fog.isExplored(c.tx, c.ty);
      const visible = b.side === SIDE.player || this.fog.isVisible(c.tx, c.ty);
      b.setVisible(explored);
      b.hb.setVisible(visible);
    }
    for (const r of this.resources) {
      const { tx, ty } = this.map.worldToTile(r.x, r.y);
      const explored = this.fog.isExplored(tx, ty);
      r.sprite.setVisible(explored);
      r.hb.setVisible(explored);
    }
  }

  private isVisibleEntity(e: IEntity): boolean {
    if (e.side === SIDE.player) return true;
    const { tx, ty } = this.map.worldToTile(e.x, e.y);
    return this.fog.isVisible(tx, ty);
  }

  private pruneDead(): void {
    this.units = this.units.filter(u => {
      if (!u.alive) {
        this.economy.removeFood(u.side, u.food);
        if (u.unitKind === 'hero_kaelen' || u.unitKind === 'hero_lyra') {
          this.handleHeroDeath(u);
        }
        return false;
      }
      return true;
    });
    this.buildings = this.buildings.filter(b => {
      if (!b.alive) {
        const def = BUILDING[b.buildingKind];
        if ((b.buildingKind === 'townhall' || b.buildingKind === 'farm') && b.completed) this.economy.removeCap(b.side, def.food);
        for (let dy = 0; dy < b.sizeTiles; dy++) for (let dx = 0; dx < b.sizeTiles; dx++) this.map.setWalkable(b.tx + dx, b.ty + dy, true);
        return false;
      }
      return true;
    });
    this.resources = this.resources.filter(r => r.alive);
    this.selected = this.selected.filter(u => u.alive);
  }

  private checkVictory(): void {
    const playerHasBase = this.buildings.some(b => b.alive && b.side === SIDE.player);
    const aiHasBase = this.buildings.some(b => b.alive && b.side === SIDE.ai);
    if (!aiHasBase && playerHasBase) this.endGame(true);
    else if (!playerHasBase && aiHasBase) this.endGame(false);
  }

  private endGame(win: boolean): void {
    if (this.gameOver) return;
    this.gameOver = true;
    const color = win ? 0x44ff88 : 0xff4444;
    const mid = this.cameras.main.midPoint;
    this.effects.shockwave(mid.x, mid.y, color);
    this.cameras.main.flash(500, (color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff);
    this.cameras.main.shake(700, 0.012);
    this.audio.play(win ? 'victory' : 'defeat', 1);
    this.tweens.timeScale = 0.35;
    window.setTimeout(() => {
      this.tweens.timeScale = 1;
      this.game.events.emit('game-over', win);
    }, 1400);
  }

  private flashMessage(text: string): void {
    this.game.events.emit('flash-message', text);
  }

  private drawRally(): void {
    this.rallyGraphics.clear();
    const b = this.selectedBuilding;
    if (!b || !b.rally || !b.completed) return;
    this.rallyGraphics.lineStyle(2, 0xffffff, 0.55);
    this.rallyGraphics.lineBetween(b.x, b.y, b.rally.x, b.rally.y);
    this.rallyGraphics.fillStyle(RACE_COLOR[b.race], 1);
    this.rallyGraphics.fillTriangle(b.rally.x, b.rally.y - 16, b.rally.x + 12, b.rally.y - 10, b.rally.x, b.rally.y - 4);
    this.rallyGraphics.lineStyle(2, 0x111111, 1);
    this.rallyGraphics.lineBetween(b.rally.x, b.rally.y - 16, b.rally.x, b.rally.y + 12);
  }

  private onUiLoad = (data: SaveData): void => {
    if (this.gameOver) return;

    // 1. Destroy existing entities silently
    for (const u of this.units) u.destroy(true);
    this.units = [];

    for (const b of this.buildings) b.destroy(true);
    this.buildings = [];

    for (const r of this.resources) {
      r.sprite.destroy();
      r.hb.destroy();
    }
    this.resources = [];

    // Clear selection
    this.selected = [];
    this.selectedBuilding = null;
    for (const r of this.selectionRings) r.destroy();
    this.selectionRings = [];
    if (this.buildingSelectionRing) this.buildingSelectionRing.destroy();
    this.buildingSelectionRing = null;

    // Reset economy counts to avoid doubling during spawn
    if (this.economy.players[SIDE.player]) {
      this.economy.players[SIDE.player].food = 0;
      this.economy.players[SIDE.player].foodCap = 0;
    }
    if (this.economy.players[SIDE.ai]) {
      this.economy.players[SIDE.ai].food = 0;
      this.economy.players[SIDE.ai].foodCap = 0;
    }

    // 2. Recreate Resources
    for (const r of data.resources) {
      const node = new ResourceNode(this, r.tx, r.ty, r.type);
      node.amount = r.amount;
      node.hp = r.amount;
      node.alive = r.alive;
      if (!r.alive) {
        node.sprite.destroy();
        node.hb.destroy();
      }
      this.resources.push(node);

      if (!r.alive && r.type === 'lumber') {
        this.map.setWalkable(r.tx, r.ty, true);
      } else if (r.alive && r.type === 'gold') {
        for (let dy = 0; dy < 3; dy++) {
          for (let dx = 0; dx < 3; dx++) {
            this.map.setWalkable(r.tx + dx, r.ty + dy, false);
          }
        }
      }
    }

    // 3. Recreate Buildings (spawnBuilding will push to this.buildings)
    for (const b of data.buildings) {
      const bld = this.spawnBuilding(b.tx, b.ty, b.kind, b.side, b.race, b.completed);
      bld.hp = b.hp;
      if (b.rally) bld.rally = new Phaser.Math.Vector2(b.rally.x, b.rally.y);
    }

    // 4. Recreate Units (spawnUnit will push to this.units)
    for (const u of data.units) {
      const unit = this.spawnUnit(u.x, u.y, u.kind, u.side, u.race);
      unit.hp = u.hp;
    }

    // 5. Restore Economy State fully
    this.economy.players[SIDE.player] = data.economy[SIDE.player];
    this.economy.players[SIDE.ai] = data.economy[SIDE.ai];
    this.economy.events.emit('changed', SIDE.player);
    this.economy.events.emit('changed', SIDE.ai);

    // 6. Restore Fog
    if (data.fog && data.fog.length === this.fog.state.length) {
      for (let i = 0; i < data.fog.length; i++) {
        this.fog.state[i] = data.fog[i];
      }
    }

    this.game.events.emit('selection-changed', { units: [], building: null });
    this.updateFog();
  };

  private applyHeroAuras(): void {
    for (const u of this.units) {
      if (u.alive && u.unitKind === 'hero_lyra') {
        for (const ally of this.units) {
          if (ally.alive && ally.side === u.side && ally !== u) {
            const d = Phaser.Math.Distance.Between(u.x, u.y, ally.x, ally.y);
            if (d <= 160) {
              (ally as any).armor = 2;
            } else {
              (ally as any).armor = 0;
            }
          }
        }
      }
    }
  }

  private applyBurn(target: IEntity, dps: number, durationSec: number, from: Unit): void {
    let ticks = durationSec;
    const timer = this.time.addEvent({
      delay: 1000,
      repeat: ticks - 1,
      callback: () => {
        if (target.alive) {
          this.dealDamage(target, dps, from, true);
          this.effects.firePuff(target.x, target.y);
        } else {
          timer.destroy();
        }
      }
    });
  }

  castSkill(hero: Unit, isAuto = false): void {
    if (!hero || !hero.alive) return;
    const now = this.time.now;
    if (hero.skillCooldowns.active && now < hero.skillCooldowns.active) {
      if (!isAuto) {
        this.flashMessage('Kỹ năng chưa hồi chiêu!');
        this.audio.play('error');
      }
      return;
    }

    if (hero.unitKind === 'hero_kaelen') {
      hero.skillCooldowns.active = now + 4000;
      this.audio.play('attack');

      let pulses = 0;
      this.time.addEvent({
        delay: 250,
        repeat: 3,
        callback: () => {
          if (!hero.alive) return;
          this.effects.fireNova(hero.x, hero.y, 120 + pulses * 18);
          const targets = this.findSplashTargets(hero, hero.side, 120 + pulses * 18);
          for (const tgt of targets) {
            this.dealDamage(tgt, 15, hero, true);
          }
          pulses++;
        }
      });
      if (!isAuto) this.flashMessage('Kaelen sử dụng Phun Lửa!');
    }

    if (hero.unitKind === 'hero_lyra') {
      hero.skillCooldowns.active = now + 4000;
      this.audio.play('train');

      this.time.addEvent({
        delay: 300,
        repeat: 2,
        callback: () => {
          if (!hero.alive) return;
          this.effects.healWave(hero.x, hero.y, 160);
          for (const ally of this.units) {
            if (ally.alive && ally.side === hero.side) {
              const d = Phaser.Math.Distance.Between(hero.x, hero.y, ally.x, ally.y);
              if (d <= 160) {
                ally.hp = Math.min(ally.maxHp, ally.hp + 15);
                ally.hb.update();
                this.effects.healPuff(ally.x, ally.y);
              }
            }
          }
        }
      });
      if (!isAuto) this.flashMessage('Lyra sử dụng Ánh Sáng Cứu Rỗi!');
    }

    this.game.events.emit('selection-changed', { units: this.selected, building: this.selectedBuilding });
  }

  private tryAutoCast(hero: Unit): void {
    const now = this.time.now;
    if (hero.skillCooldowns.active && now < hero.skillCooldowns.active) return;

    if (hero.unitKind === 'hero_kaelen') {
      const enemies = this.units.filter(u => u.alive && u.side !== hero.side && u.side !== SIDE.neutral && Phaser.Math.Distance.Between(hero.x, hero.y, u.x, u.y) <= 120);
      const enemyB = this.buildings.filter(b => b.alive && b.side !== hero.side && Phaser.Math.Distance.Between(hero.x, hero.y, b.x, b.y) <= 120);
      if (enemies.length >= 1 || enemyB.length >= 1) {
        this.castSkill(hero, true);
      }
    } else if (hero.unitKind === 'hero_lyra') {
      const needsHeal = this.units.some(ally => ally.alive && ally.side === hero.side && ally.hp < ally.maxHp * 0.85 && Phaser.Math.Distance.Between(hero.x, hero.y, ally.x, ally.y) <= 160);
      if (needsHeal) {
        this.castSkill(hero, true);
      }
    }
  }

  private handleHeroDeath(hero: Unit): void {
    let record = this.deadHeroes.find(h => h.kind === hero.unitKind);
    if (!record) {
      record = { kind: hero.unitKind, respawnTimer: 0, costGold: 0, deathCount: 0 };
      this.deadHeroes.push(record);
    }
    record.deathCount++;

    const mins = Math.floor(this.time.now / 60000);
    const baseTime = 20;
    const timePerDeath = 10;
    const timePerMin = 2;
    record.respawnTimer = baseTime + (record.deathCount - 1) * timePerDeath + mins * timePerMin;

    const baseGold = 150;
    const goldPerDeath = 75;
    const goldPerMin = 15;
    record.costGold = baseGold + (record.deathCount - 1) * goldPerDeath + mins * goldPerMin;

    if (hero.side === SIDE.player) {
      this.flashMessage(`Anh Hùng ${hero.unitKind === 'hero_kaelen' ? 'Kaelen' : 'Lyra'} đã hi sinh!`);
    }
  }

  private updateHeroRespawn(dt: number): void {
    if (!this.deadHeroes) return;

    const playerShrine = this.buildings.find(b => b.alive && b.completed && b.side === SIDE.player && b.buildingKind === 'legacy_shrine');
    const aiShrine = this.buildings.find(b => b.alive && b.completed && b.side === SIDE.ai && b.buildingKind === 'legacy_shrine');

    for (let i = this.deadHeroes.length - 1; i >= 0; i--) {
      const h = this.deadHeroes[i];
      const side = (h.kind === 'hero_kaelen' && this.playerRace === 'alliance') || (h.kind === 'hero_lyra' && this.playerRace === 'horde')
        ? SIDE.player
        : SIDE.ai;

      const shrine = side === SIDE.player ? playerShrine : aiShrine;
      if (!shrine) continue;

      h.respawnTimer -= dt / 1000;

      if (h.respawnTimer <= 0) {
        const econ = this.economy.get(side);
        if (econ.gold >= h.costGold) {
          this.economy.spend(side, h.costGold, 0);

          const spawnPos = this.findSpawnPoint(shrine);
          if (spawnPos) {
            const u = this.spawnUnit(spawnPos.x, spawnPos.y, h.kind, side, shrine.race);
            this.effects.heroSpawn(spawnPos.x, spawnPos.y, h.kind === 'hero_kaelen' ? 0xff5500 : 0x00ffaa);
            if (side === SIDE.player) {
              this.audio.play('train');
              this.flashMessage(`Anh Hùng ${h.kind === 'hero_kaelen' ? 'Kaelen' : 'Lyra'} đã hồi sinh!`);
            }
            this.deadHeroes.splice(i, 1);
          }
        }
      }
    }
  }
}

class Projectile {
  sprite: Phaser.GameObjects.Sprite;
  alive = true;
  speed: number;
  private trailMs = 0;
  private trailKind: 'arrow' | 'siege' | 'magic';

  constructor(
    private scene: GameScene,
    x: number,
    y: number,
    public target: IEntity,
    public side: Side,
    public damage: number,
    public splashRadius: number,
    texture: string,
    public source?: IEntity
  ) {
    this.sprite = scene.add.sprite(x, y, texture).setDepth(40);
    this.speed = splashRadius > 0 ? 280 : 430;
    this.trailKind = splashRadius > 0 ? 'siege' : texture === 'projectile_tower' ? 'magic' : 'arrow';
  }

  get x(): number { return this.sprite.x; }
  get y(): number { return this.sprite.y; }

  update(dt: number): void {
    if (!this.alive) return;
    if (!this.target.alive) { this.destroy(); return; }
    const dx = this.target.x - this.sprite.x;
    const dy = this.target.y - this.sprite.y;
    const d = Math.hypot(dx, dy);
    const step = (this.speed * dt) / 1000;
    this.trailMs += dt;
    if (this.trailMs > VISUALS.projectileTrailMs && this.sprite.visible) {
      this.trailMs = 0;
      this.scene.effects.projectileTrail(this.sprite.x, this.sprite.y, this.sprite.rotation, this.trailKind);
    }
    if (d <= step + 3) {
      this.scene.resolveProjectileHit(this);
      this.destroy();
      return;
    }
    this.sprite.x += (dx / d) * step;
    this.sprite.y += (dy / d) * step;
    this.sprite.rotation = Math.atan2(dy, dx);
  }

  setVisible(v: boolean): void { this.sprite.setVisible(v); }

  destroy(): void {
    if (!this.alive) return;
    this.sprite.destroy();
    this.alive = false;
  }
}
