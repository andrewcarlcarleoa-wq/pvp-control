import { type ComboPreference, type PlaystyleDefinition, type StrafeSide } from './playstyles';
export interface PlaystyleUpdate {
    health?: number;
    targetHealth?: number | null;
    armorRatio?: number | null;
    opponentRecovering?: boolean;
    opponentLaunching?: boolean;
}
export declare class PlaystyleController {
    readonly bot: any;
    readonly config: Record<string, any>;
    readonly style: PlaystyleDefinition;
    readonly identity: string;
    baseAggression: number;
    aggression: number;
    readonly spacingBias: number;
    readonly preferredStrafeSide: StrafeSide;
    readonly comboPreference: ComboPreference;
    advantage: number;
    armorRatio: number;
    selectedAdaptiveMode: string | null;
    modeDecisionUntil: number;
    constructor(bot: any, config?: Record<string, any>);
    randomBetween(minimum: number, maximum: number): number;
    update({ health, targetHealth, armorRatio, opponentRecovering, opponentLaunching }?: PlaystyleUpdate): void;
    selectMode(baseMode: string, { distance, health }?: {
        distance?: number;
        health?: number;
    }): string;
    movement(): {
        spacingOffset: number;
        preferredStrafeSide: StrafeSide;
        aggression: number;
        advantage: number;
    };
    nextStrafeInterval(baseMs: number): number;
    nextStrafeSide(current: StrafeSide): StrafeSide;
    status(): Record<string, unknown>;
}
