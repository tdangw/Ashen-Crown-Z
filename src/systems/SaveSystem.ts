import { UnitKind, BuildingKind, Side, Race, UpgradeType } from '../config';
import { PlayerState } from './Economy';
import { ResourceType } from '../entities/ResourceNode';

export interface SaveData {
  economy: Record<number, PlayerState>;
  units: {
    kind: UnitKind;
    side: Side;
    race: Race;
    x: number;
    y: number;
    hp: number;
  }[];
  buildings: {
    kind: BuildingKind;
    side: Side;
    race: Race;
    tx: number;
    ty: number;
    hp: number;
    completed: boolean;
    rally: { x: number; y: number } | null;
  }[];
  resources: {
    type: ResourceType;
    tx: number;
    ty: number;
    amount: number;
    alive: boolean;
  }[];
  fog: number[];
}

const SAVE_KEY = 'ashen_crown_z_save';

export class SaveSystem {
  static save(data: SaveData): void {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  }

  static load(): SaveData | null {
    const str = localStorage.getItem(SAVE_KEY);
    if (!str) return null;
    try {
      return JSON.parse(str) as SaveData;
    } catch (e) {
      console.error('Failed to parse save data', e);
      return null;
    }
  }

  static hasSave(): boolean {
    return localStorage.getItem(SAVE_KEY) !== null;
  }
}
