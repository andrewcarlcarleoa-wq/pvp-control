"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AdaptiveTacticsEngine = void 0;
function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}
function recent(at, timestamp, windowMs) {
    return timestamp > 0 && at >= timestamp && at - timestamp <= windowMs;
}
class AdaptiveTacticsEngine {
    currentMode = null;
    changedAt = 0;
    lastAt = 0;
    aggression = 1;
    spacing = 0;
    reset() {
        this.currentMode = null;
        this.changedAt = 0;
        this.lastAt = 0;
    }
    evaluate(input) {
        const { at, style, self, opponent } = input;
        const health = Number.isFinite(self.health) ? self.health : 20;
        const armor = self.armorRatio == null ? 1 : self.armorRatio;
        const targetHealth = opponent?.health ?? 20;
        const allies = Math.max(0, self.alliesNearby || 0);
        const enemies = Math.max(1, self.enemiesNearby || 1);
        const localDeficit = enemies - (allies + 1);
        const lethalWindow = targetHealth <= 3.2 && self.distance <= 3.6 && style.retreatBias < 0.8;
        const lowResources = health <= 5.2 || armor <= 0.16 || (health <= 10 && localDeficit >= 2);
        let mode = 'pressure';
        let combo = style.comboPreference;
        let reason = `${style.family} baseline`;
        let preferAxe = false;
        let spacingAdjustment = 0;
        let aggressionAdjustment = 0;
        if (lowResources && !lethalWindow) {
            mode = enemies >= 2 || self.distance > 4 ? 'kite' : 'disengage';
            combo = 0;
            reason = localDeficit >= 2 ? 'outnumbered with low resources' : 'low health or armor';
            spacingAdjustment = 0.22;
            aggressionAdjustment = -0.32 * style.retreatBias;
        }
        else if (targetHealth <= 4.5 && self.distance <= 6.5) {
            mode = 'punish';
            combo = style.aggression >= 1 ? 1 : 2;
            reason = 'opponent in kill range';
            spacingAdjustment = -0.10;
            aggressionAdjustment = 0.16;
        }
        else if (recent(at, opponent?.lastHealAt || 0, 1800) || recent(at, opponent?.lastMendAt || 0, 2200)) {
            mode = 'punish';
            combo = style.punishBias >= 0.85 ? 1 : 2;
            reason = recent(at, opponent?.lastMendAt || 0, 2200) ? 'opponent mending' : 'opponent healing';
            spacingAdjustment = -0.08;
            aggressionAdjustment = 0.14 * style.punishBias;
        }
        else if (recent(at, opponent?.lastWindChargeAt || 0, 1800) || (opponent?.airborne && opponent.heldItem === 'wind_charge')) {
            mode = 'orbit';
            combo = 0;
            reason = 'aerial Mace setup';
            spacingAdjustment = 0.16;
            aggressionAdjustment = -0.08;
        }
        else if (opponent?.heldItem === 'shield' || recent(at, opponent?.lastShieldAt || 0, 1200)) {
            mode = 'counter';
            combo = 2;
            preferAxe = true;
            reason = 'shield raised';
            spacingAdjustment = -0.02;
        }
        else if (recent(at, opponent?.lastBowAt || 0, 2000) ||
            (self.distance > 5.5 && (opponent?.closingSpeed || 0) < 0.2)) {
            mode = 'intercept';
            combo = 1;
            reason = recent(at, opponent?.lastBowAt || 0, 2000) ? 'ranged pressure' : 'closing a kiting gap';
            spacingAdjustment = -0.04;
            aggressionAdjustment = 0.06;
        }
        else if (opponent?.pattern === 'jump-strafe') {
            mode = style.family === 'interceptor' || style.family === 'skirmisher' ? 'intercept' : 'counter';
            combo = 2;
            reason = 'jump-strafe pattern';
            spacingAdjustment = 0.04;
        }
        else if (opponent?.pattern === 'jump') {
            mode = 'counter';
            combo = 2;
            reason = 'jump-crit pattern';
            spacingAdjustment = 0.03;
        }
        else if (opponent?.pattern === 'strafe') {
            mode = style.aggression >= 1.02 ? 'intercept' : 'counter';
            combo = style.aggression >= 1.02 ? 1 : 2;
            reason = 'lateral strafe pattern';
            spacingAdjustment = 0.02;
        }
        else if (opponent?.pattern === 'retreating' || recent(at, opponent?.lastPearlAt || 0, 1800)) {
            mode = 'intercept';
            combo = 1;
            reason = recent(at, opponent?.lastPearlAt || 0, 1800) ? 'pearl disengage' : 'opponent retreating';
            spacingAdjustment = -0.06;
            aggressionAdjustment = 0.08;
        }
        else if (opponent?.comboPattern === 'combo' && health <= 12) {
            mode = 'counter';
            combo = 2;
            reason = 'opponent combo pressure';
            spacingAdjustment = 0.08;
            aggressionAdjustment = -0.05;
        }
        else {
            if (style.family === 'skirmisher')
                mode = 'orbit';
            else if (style.family === 'counter' || style.family === 'sentinel')
                mode = 'counter';
            else if (style.family === 'interceptor')
                mode = 'intercept';
            else
                mode = 'pressure';
        }
        const confidence = lowResources ? 0.95 : opponent?.confidence ?? 0.2;
        const dwellMs = Math.round(650 + style.reactionScale * 350);
        const emergency = mode === 'disengage' || mode === 'kite' || mode === 'punish';
        if (this.currentMode && this.currentMode !== mode && at - this.changedAt < dwellMs && !emergency) {
            reason = `hold ${this.currentMode}`;
            mode = this.currentMode;
        }
        if (this.currentMode !== mode) {
            this.currentMode = mode;
            this.changedAt = at;
        }
        const healthAdvantage = clamp((health - targetHealth) / 40, -0.25, 0.25);
        let wantedAggression = style.aggression + healthAdvantage + aggressionAdjustment - Math.max(0, localDeficit) * 0.08;
        if (mode === 'kite' || mode === 'disengage')
            wantedAggression -= 0.10;
        wantedAggression = clamp(wantedAggression, 0.58, 1.32);
        const modeSpacing = {
            pressure: -0.02,
            counter: 0.03,
            orbit: 0.10,
            intercept: -0.05,
            disengage: 0.24,
            punish: -0.08,
            kite: 0.20
        };
        const wantedSpacing = clamp(style.spacingBias + spacingAdjustment + modeSpacing[mode] + (1 - wantedAggression) * 0.12, -0.25, 0.35);
        const dt = this.lastAt ? clamp(at - this.lastAt, 1, 1000) : 1000;
        this.lastAt = at;
        const blend = 1 - Math.exp(-dt / 450);
        if (dt >= 1000 || !Number.isFinite(this.aggression)) {
            this.aggression = wantedAggression;
            this.spacing = wantedSpacing;
        }
        else {
            this.aggression += (wantedAggression - this.aggression) * blend;
            this.spacing += (wantedSpacing - this.spacing) * blend;
        }
        const patternLead = opponent?.pattern === 'jump-strafe' ? 0.035 : opponent?.pattern === 'strafe' ? 0.02 : 0;
        const distanceLead = Math.max(0, self.distance - 2) * 0.012;
        const modeLead = mode === 'intercept' ? 0.025 : mode === 'orbit' ? 0.015 : 0;
        const predictionLeadSeconds = clamp(style.predictionLeadSeconds + patternLead + distanceLead + modeLead, 0.05, 0.30);
        const strafeSide = opponent && opponent.lateralSign !== 0 && confidence >= 0.35
            ? opponent.lateralSign > 0 ? 'left' : 'right'
            : style.preferredStrafeSide;
        return {
            mode,
            aggression: Math.round(this.aggression * 1000) / 1000,
            spacingOffset: Math.round(this.spacing * 1000) / 1000,
            comboPreference: combo,
            strafeSide,
            predictionLeadSeconds: Math.round(predictionLeadSeconds * 1000) / 1000,
            preferAxe,
            confidence: Math.round(confidence * 100) / 100,
            reason,
            changedAt: this.changedAt
        };
    }
}
exports.AdaptiveTacticsEngine = AdaptiveTacticsEngine;
