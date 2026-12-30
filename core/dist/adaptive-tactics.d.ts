import type { OpponentSummary } from './opponent-model';
import type { ComboPreference, PlaystyleDefinition, StrafeSide } from './playstyles';
export type TacticalMode = 'pressure' | 'counter' | 'orbit' | 'intercept' | 'disengage' | 'punish' | 'kite';
export interface TacticalInput {
    at: number;
    style: PlaystyleDefinition;
    self: {
        health: number;
        armorRatio: number | null;
        distance: number;
        alliesNearby?: number;
        enemiesNearby?: number;
        onGround?: boolean;
    };
    opponent: OpponentSummary | null;
}
export interface TacticalDecision {
    mode: TacticalMode;
    aggression: number;
    spacingOffset: number;
    comboPreference: ComboPreference;
    strafeSide: StrafeSide;
    predictionLeadSeconds: number;
    preferAxe: boolean;
    confidence: number;
    reason: string;
    changedAt: number;
}
export declare class AdaptiveTacticsEngine {
    private currentMode;
    private changedAt;
    private lastAt;
    private aggression;
    private spacing;
    reset(): void;
    evaluate(input: TacticalInput): TacticalDecision;
}
