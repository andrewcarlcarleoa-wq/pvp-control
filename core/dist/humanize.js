"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HumanizeController = void 0;
function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}
function wrapAngle(angle) {
    let wrapped = angle;
    while (wrapped > Math.PI)
        wrapped -= Math.PI * 2;
    while (wrapped < -Math.PI)
        wrapped += Math.PI * 2;
    return wrapped;
}
class HumanizeController {
    bot;
    config;
    Vec3;
    now;
    sleep;
    lastAim = null;
    lastTargetKey = null;
    aimError;
    lastErrorAt = 0;
    lastAimAt = 0;
    reactionPending = new Map();
    lastInputAt = 0;
    lastLookStepAt = 0;
    lookVelocityYaw = 0;
    lookVelocityPitch = 0;
    lastLookKey = null;
    reactionScale;
    constructor(bot, config = {}, adapters) {
        this.bot = bot;
        this.config = config;
        this.Vec3 = adapters.Vec3;
        this.now = adapters.now;
        this.sleep = adapters.sleep;
        this.aimError = new this.Vec3(0, 0, 0);
        const configured = Number(config.reactionScale);
        this.reactionScale = Number.isFinite(configured) ? clamp(configured, 0.75, 1.25) : 1;
    }
    enabled() {
        return this.config.enabled !== false;
    }
    randomBetween(minimum, maximum) {
        return minimum + Math.random() * (maximum - minimum);
    }
    jitter(amount) {
        return amount ? this.randomBetween(-amount, amount) : 0;
    }
    targetKey(context = {}) {
        const target = context.target?.id ?? context.target?.username ?? context.targetId ?? null;
        return `${target ?? 'none'}:${context.action || 'track'}`;
    }
    aimPosition(position, context = {}) {
        if (!this.enabled() || !position)
            return position;
        const key = this.targetKey(context);
        if (key !== this.lastTargetKey) {
            this.lastTargetKey = key;
            this.lastAim = null;
            this.aimError = new this.Vec3(0, 0, 0);
        }
        const at = this.now();
        const errorIntervalMs = this.config.errorIntervalMs ?? 150;
        if (at - this.lastErrorAt >= errorIntervalMs) {
            this.lastErrorAt = at;
            const jitterXZ = this.config.aimJitter ?? 0.018;
            const jitterY = this.config.verticalJitter ?? 0.012;
            const wantedError = new this.Vec3(this.jitter(jitterXZ), this.jitter(jitterY), this.jitter(jitterXZ));
            const errorFactor = 1 - Math.exp(-(this.config.errorResponsiveness ?? 7) * errorIntervalMs / 1000);
            this.aimError = this.aimError.plus(wantedError.minus(this.aimError).scaled(errorFactor));
        }
        const velocity = context.target?.velocity || new this.Vec3(0, 0, 0);
        const trackingLag = this.config.trackingLagSeconds ?? 0.045;
        const wanted = position.plus(this.aimError).minus(new this.Vec3(Number(velocity.x) || 0, Number(velocity.y) || 0, Number(velocity.z) || 0).scaled(trackingLag));
        if (!this.lastAim) {
            this.lastAim = new this.Vec3(wanted.x, wanted.y, wanted.z);
            this.lastAimAt = at;
            return wanted;
        }
        const dt = clamp((at - this.lastAimAt) / 1000, 0.001, 0.12);
        const responsiveness = this.config.aimResponsiveness ?? 11;
        const delta = wanted.minus(this.lastAim);
        const distance = Math.hypot(delta.x, delta.y, delta.z);
        const friction = clamp(distance / (this.config.aimFrictionRadius ?? 0.6), 0.2, 1);
        const factor = (1 - Math.exp(-responsiveness * dt)) * friction;
        let next = this.lastAim.plus(delta.scaled(factor));
        const maxStep = this.config.maxAimStep ?? 0.65;
        const step = next.minus(this.lastAim);
        const stepLength = Math.hypot(step.x, step.y, step.z);
        if (maxStep > 0 && stepLength > maxStep)
            next = this.lastAim.plus(step.scaled(maxStep / stepLength));
        this.lastAim = new this.Vec3(next.x, next.y, next.z);
        this.lastAimAt = at;
        return next;
    }
    lookAngles(position) {
        const entity = this.bot.entity;
        const eyeHeight = entity?.eyeHeight ?? 1.62;
        const delta = position.minus(entity.position.offset(0, eyeHeight, 0));
        const groundDistance = Math.hypot(delta.x, delta.z);
        return {
            yaw: Math.atan2(-delta.x, -delta.z),
            pitch: Math.atan2(delta.y, groundDistance)
        };
    }
    async look(yaw, pitch, force = true, context = {}) {
        if (!this.bot.entity || typeof this.bot.look !== 'function')
            return false;
        if (!this.enabled()) {
            await this.bot.look(yaw, pitch, force);
            return true;
        }
        const key = `${context.action || 'look'}:${context.target?.id ?? context.targetId ?? 'none'}`;
        if (key !== this.lastLookKey) {
            this.lastLookKey = key;
            this.lookVelocityYaw = 0;
            this.lookVelocityPitch = 0;
        }
        const step = async () => {
            const at = this.now();
            const dt = this.lastLookStepAt ? clamp((at - this.lastLookStepAt) / 1000, 0.016, 0.1) : 0.05;
            this.lastLookStepAt = at;
            const currentYaw = Number(this.bot.entity.yaw) || 0;
            const currentPitch = Number(this.bot.entity.pitch) || 0;
            const yawDelta = wrapAngle(yaw - currentYaw);
            const pitchDelta = clamp(pitch - currentPitch, -Math.PI, Math.PI);
            const yawSpeed = (this.config.yawTurnDegreesPerSecond ?? 560) * Math.PI / 180;
            const pitchSpeed = (this.config.pitchTurnDegreesPerSecond ?? 440) * Math.PI / 180;
            const acceleration = (this.config.turnAccelerationDegreesPerSecond2 ?? 2500) * Math.PI / 180;
            const response = this.config.turnResponsiveness ?? 12;
            const wantedYawVelocity = clamp(yawDelta * response, -yawSpeed, yawSpeed);
            const wantedPitchVelocity = clamp(pitchDelta * response, -pitchSpeed, pitchSpeed);
            const maxVelocityChange = acceleration * dt;
            this.lookVelocityYaw += clamp(wantedYawVelocity - this.lookVelocityYaw, -maxVelocityChange, maxVelocityChange);
            this.lookVelocityPitch += clamp(wantedPitchVelocity - this.lookVelocityPitch, -maxVelocityChange, maxVelocityChange);
            let yawStep = this.lookVelocityYaw * dt;
            let pitchStep = this.lookVelocityPitch * dt;
            if (Math.abs(yawStep) > Math.abs(yawDelta))
                yawStep = yawDelta;
            if (Math.abs(pitchStep) > Math.abs(pitchDelta))
                pitchStep = pitchDelta;
            await this.bot.look(currentYaw + yawStep, currentPitch + pitchStep, force);
            return Math.abs(wrapAngle(yaw - (currentYaw + yawStep))) + Math.abs(pitch - (currentPitch + pitchStep));
        };
        let error = await step();
        if (context.flick) {
            const deadline = this.now() + (context.flickMs ?? this.config.flickMs ?? 280);
            while (error > 0.055 && this.now() < deadline) {
                await this.sleep(16);
                error = await step();
            }
        }
        return true;
    }
    async lookAt(position, force = true, context = {}) {
        if (!position || !this.bot.entity)
            return false;
        const wanted = this.aimPosition(position, context);
        if (typeof this.bot.look !== 'function') {
            await this.bot.lookAt(wanted, force);
            return true;
        }
        const angles = this.lookAngles(wanted);
        const flick = context.flick || ['mace-launch', 'potion-down', 'mend-throw'].includes(context.action);
        return this.look(angles.yaw, angles.pitch, force, { ...context, flick });
    }
    clickDelayMs() {
        if (!this.enabled())
            return 0;
        const minimum = this.config.clickMinMs ?? 45;
        const maximum = this.config.clickMaxMs ?? 110;
        return Math.round(this.randomBetween(minimum, maximum) * this.reactionScale);
    }
    actionDelayMs(kind = 'input') {
        if (!this.enabled())
            return 0;
        const critical = kind === 'totem' || kind === 'critical-recovery';
        const minimum = critical ? (this.config.criticalActionMinMs ?? 50) : (this.config.actionMinMs ?? 50);
        const maximum = critical ? (this.config.criticalActionMaxMs ?? 100) : (this.config.actionMaxMs ?? 140);
        return Math.round(this.randomBetween(minimum, maximum) * this.reactionScale);
    }
    reactionDelayMs(options = {}) {
        if (!this.enabled())
            return 0;
        const minimum = options.minMs ?? this.config.reactionMinMs ?? 150;
        const maximum = options.maxMs ?? this.config.reactionMaxMs ?? 300;
        return Math.round(this.randomBetween(minimum, maximum) * this.reactionScale);
    }
    reactionReady(key, active = true, options = {}) {
        if (!this.enabled())
            return active;
        if (!active) {
            this.reactionPending.delete(key);
            return false;
        }
        const at = this.now();
        let pending = this.reactionPending.get(key);
        if (!pending) {
            pending = { observedAt: at, readyAt: at + this.reactionDelayMs(options) };
            this.reactionPending.set(key, pending);
        }
        return at >= pending.readyAt;
    }
    consumeReaction(key) {
        this.reactionPending.delete(key);
    }
    async waitAction(kind = 'input') {
        const delay = this.actionDelayMs(kind);
        const remaining = Math.max(0, this.lastInputAt + delay - this.now());
        if (remaining > 0)
            await this.sleep(remaining);
        this.lastInputAt = this.now();
    }
    async waitClick() {
        const delay = this.clickDelayMs();
        if (delay > 0)
            await this.sleep(delay);
        this.lastInputAt = this.now();
    }
    async waitReaction(options = {}) {
        const delay = this.reactionDelayMs(options);
        if (delay > 0)
            await this.sleep(delay);
    }
    status() {
        return {
            enabled: this.enabled(),
            playstyleKey: this.config.playstyleKey || null,
            aimJitter: this.config.aimJitter ?? 0.018,
            reactionScale: this.reactionScale,
            pendingReactions: this.reactionPending.size,
            lastInputAgeMs: this.lastInputAt ? this.now() - this.lastInputAt : null,
            lastAimAgeMs: this.lastAim ? this.now() - this.lastAimAt : null
        };
    }
}
exports.HumanizeController = HumanizeController;
