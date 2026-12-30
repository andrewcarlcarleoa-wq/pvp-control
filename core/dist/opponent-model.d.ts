export interface Vec3Like {
    x: number;
    y: number;
    z: number;
}
export type MovementPattern = 'unknown' | 'linear' | 'strafe' | 'jump' | 'jump-strafe' | 'retreating';
export type ComboPattern = 'unknown' | 'single' | 'pressure' | 'combo';
export type OpponentActionType = 'attack' | 'crit' | 'shield' | 'heal' | 'mend' | 'pearl' | 'wind-charge' | 'bow';
export interface OpponentSample {
    at: number;
    position: Vec3Like;
    observerPosition?: Vec3Like | null;
    velocity?: Vec3Like | null;
    onGround?: boolean;
    health?: number | null;
    heldItem?: string;
}
export interface OpponentAction {
    type: OpponentActionType;
    at: number;
}
export interface OpponentSummary {
    key: string;
    samples: number;
    durationMs: number;
    confidence: number;
    pattern: MovementPattern;
    comboPattern: ComboPattern;
    range: number;
    closingSpeed: number;
    velocity: Vec3Like;
    lateralSign: -1 | 0 | 1;
    airborne: boolean;
    health: number | null;
    heldItem: string;
    attacksRecent: number;
    critShare: number;
    lastAttackAt: number;
    lastCritAt: number;
    lastShieldAt: number;
    lastHealAt: number;
    lastMendAt: number;
    lastPearlAt: number;
    lastWindChargeAt: number;
    lastBowAt: number;
}
export declare class OpponentModel {
    readonly key: string;
    private readonly windowMs;
    private samples;
    private actions;
    constructor(key: string, windowMs?: number);
    observe(sample: OpponentSample): void;
    recordAction(type: OpponentActionType, at: number): void;
    private prune;
    summary(at: number): OpponentSummary;
}
export declare class OpponentTracker {
    private readonly windowMs;
    private readonly models;
    constructor(windowMs?: number);
    private model;
    observe(key: string, sample: OpponentSample): void;
    recordAction(key: string, type: OpponentActionType, at: number): void;
    summary(key: string, at: number): OpponentSummary;
    prune(at: number): void;
}
