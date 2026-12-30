export interface Vec3Instance {
    x: number;
    y: number;
    z: number;
    plus(other: Vec3Instance): Vec3Instance;
    minus(other: Vec3Instance): Vec3Instance;
    scaled(factor: number): Vec3Instance;
}
export interface Vec3Constructor {
    new (x: number, y: number, z: number): Vec3Instance;
}
export interface HumanizeAdapters {
    Vec3: Vec3Constructor;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
}
interface PendingReaction {
    observedAt: number;
    readyAt: number;
}
export declare class HumanizeController {
    readonly bot: any;
    config: Record<string, any>;
    readonly Vec3: Vec3Constructor;
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
    lastAim: Vec3Instance | null;
    lastTargetKey: string | null;
    aimError: Vec3Instance;
    lastErrorAt: number;
    lastAimAt: number;
    reactionPending: Map<string, PendingReaction>;
    lastInputAt: number;
    lastLookStepAt: number;
    lookVelocityYaw: number;
    lookVelocityPitch: number;
    lastLookKey: string | null;
    reactionScale: number;
    constructor(bot: any, config: Record<string, any> | undefined, adapters: HumanizeAdapters);
    enabled(): boolean;
    randomBetween(minimum: number, maximum: number): number;
    jitter(amount: number): number;
    targetKey(context?: Record<string, any>): string;
    aimPosition(position: Vec3Instance, context?: Record<string, any>): Vec3Instance;
    lookAngles(position: Vec3Instance): {
        yaw: number;
        pitch: number;
    };
    look(yaw: number, pitch: number, force?: boolean, context?: Record<string, any>): Promise<boolean>;
    lookAt(position: Vec3Instance, force?: boolean, context?: Record<string, any>): Promise<boolean>;
    clickDelayMs(): number;
    actionDelayMs(kind?: string): number;
    reactionDelayMs(options?: Record<string, number>): number;
    reactionReady(key: string, active?: boolean, options?: Record<string, number>): boolean;
    consumeReaction(key: string): void;
    waitAction(kind?: string): Promise<void>;
    waitClick(): Promise<void>;
    waitReaction(options?: Record<string, number>): Promise<void>;
    status(): Record<string, unknown>;
}
export {};
