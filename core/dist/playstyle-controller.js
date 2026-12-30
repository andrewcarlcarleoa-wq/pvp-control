"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlaystyleController = void 0;
const playstyles_1 = require("./playstyles");
function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}
// Stable configured identity plus slowly changing fight assessment. No username
// hash participates in style selection.
class PlaystyleController {
    bot;
    config;
    style;
    identity;
    baseAggression;
    aggression;
    spacingBias;
    preferredStrafeSide;
    comboPreference;
    advantage = 0;
    armorRatio = 1;
    selectedAdaptiveMode = null;
    modeDecisionUntil = 0;
    constructor(bot, config = {}) {
        this.bot = bot;
        this.config = config;
        this.style = (0, playstyles_1.resolvePlaystyle)(config);
        this.identity = String(config.identity || this.style.key);
        const legacyOverride = !config.styleKey && config.styleId == null;
        this.baseAggression = legacyOverride && Number.isFinite(Number(config.baseAggression))
            ? clamp(Number(config.baseAggression), 0.55, 1.32)
            : this.style.aggression;
        this.aggression = this.baseAggression;
        this.spacingBias = legacyOverride && Number.isFinite(Number(config.spacingBias))
            ? clamp(Number(config.spacingBias), -0.25, 0.35)
            : this.style.spacingBias;
        this.preferredStrafeSide = legacyOverride && ['left', 'right'].includes(config.preferredStrafeSide)
            ? config.preferredStrafeSide
            : this.style.preferredStrafeSide;
        this.comboPreference = legacyOverride && [0, 1, 2].includes(config.comboPreference)
            ? config.comboPreference
            : this.style.comboPreference;
    }
    randomBetween(minimum, maximum) {
        return minimum + Math.random() * (maximum - minimum);
    }
    update({ health = 20, targetHealth = null, armorRatio = null, opponentRecovering = false, opponentLaunching = false } = {}) {
        if (Number.isFinite(targetHealth)) {
            const wantedAdvantage = clamp((health - Number(targetHealth)) / 20, -1, 1);
            this.advantage += (wantedAdvantage - this.advantage) * 0.08;
        }
        else {
            this.advantage *= 0.98;
        }
        if (Number.isFinite(armorRatio)) {
            this.armorRatio += (clamp(Number(armorRatio), 0, 1) - this.armorRatio) * 0.08;
        }
        const lowHealthCaution = (health <= 7 ? 0.32 : health <= 11 ? 0.14 : 0) * this.style.retreatBias;
        const armorCaution = (this.armorRatio < 0.3 ? 0.22 : this.armorRatio < 0.5 ? 0.08 : 0) * this.style.retreatBias;
        const opening = (opponentRecovering ? 0.09 : 0) * this.style.punishBias +
            (opponentLaunching ? 0.05 : 0) * this.style.punishBias;
        const wanted = clamp(this.baseAggression + this.advantage * 0.32 + opening - lowHealthCaution - armorCaution, 0.55, 1.32);
        this.aggression += (wanted - this.aggression) * 0.06;
    }
    selectMode(baseMode, { distance = Infinity, health = 20 } = {}) {
        const adaptable = ['strafe_combo', 'crit_combo', 'ws_combo', 'hit_select'].includes(baseMode);
        if (!adaptable)
            return baseMode;
        const at = Date.now();
        if (this.selectedAdaptiveMode && at < this.modeDecisionUntil)
            return this.selectedAdaptiveMode;
        let next = baseMode;
        if (health <= 8 || this.armorRatio < 0.25 || this.advantage < -0.3) {
            next = 'strafe_combo';
        }
        else if (distance <= 2.5 && this.aggression > 1.02 && this.comboPreference !== 0) {
            next = this.comboPreference === 1 ? 'ws_combo' : 'crit_combo';
        }
        else if (this.aggression < 0.82) {
            next = 'strafe_combo';
        }
        this.selectedAdaptiveMode = next;
        this.modeDecisionUntil = at + this.randomBetween(800, 1500);
        return next;
    }
    movement() {
        return {
            spacingOffset: this.spacingBias + (1 - this.aggression) * 0.35,
            preferredStrafeSide: this.preferredStrafeSide,
            aggression: this.aggression,
            advantage: this.advantage
        };
    }
    nextStrafeInterval(baseMs) {
        return baseMs * this.randomBetween(0.78, 1.34) * this.style.strafeTempo / clamp(this.aggression, 0.8, 1.2);
    }
    nextStrafeSide(current) {
        if (Math.random() < this.style.strafeHoldProbability)
            return current;
        return current === 'left' ? 'right' : 'left';
    }
    status() {
        return {
            identity: this.identity,
            styleId: this.style.id,
            styleKey: this.style.key,
            styleName: this.style.name,
            family: this.style.family,
            variant: this.style.variant,
            aggression: this.aggression,
            baseAggression: this.baseAggression,
            comboPreference: this.comboPreference,
            advantage: this.advantage,
            armorRatio: this.armorRatio,
            spacingBias: this.spacingBias,
            preferredStrafeSide: this.preferredStrafeSide,
            adaptiveMode: this.selectedAdaptiveMode
        };
    }
}
exports.PlaystyleController = PlaystyleController;
