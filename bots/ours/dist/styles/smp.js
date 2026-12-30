"use strict";
/**
 * SMP kit PvP controller.
 *
 * Loadout: enchanted netherite armor, netherite sword + axe, shield (offhand),
 * bow with tipped arrows, 3 totems, golden apples, ender pearls, cobwebs,
 * XP bottles, and Strength/Swiftness/Fire Resistance splash potions.
 *
 * The combat controller stays the single arbiter of swings and movement; this
 * class only supplies the SMP-specific decisions so no two systems fight over
 * the hand or the offhand.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SmpController = void 0;
const { now, sleep, entityDistance } = require('../../src/modules/util');
class SmpController {
    bot;
    config;
    inventory;
    healing;
    utility;
    ranged;
    combat;
    lastShieldRaiseAt = 0;
    lastThreatLogAt = 0;
    lastTrapAt = 0;
    totemRecoveryBusy = false;
    step = 'idle';
    constructor(bot, config, inventory, healing, utility, ranged, combat) {
        this.bot = bot;
        this.config = config || {};
        this.inventory = inventory;
        this.healing = healing;
        this.utility = utility;
        this.ranged = ranged;
        this.combat = combat;
    }
    targetHasShield(target) {
        if (!target)
            return false;
        return Object.values(target.equipment || {}).some((item) => item?.name === 'shield');
    }
    /**
     * Entity metadata hand state (index 8) is non-zero while an item is in use,
     * which is what "raised shield" actually means — merely carrying a shield in
     * the offhand is not blocking. Fall back to the explicit usingHeldItem flag.
     */
    /**
     * Living-entity metadata index 8 is the "item in use" hand-state byte.
     * prismarine-entity stores metadata as a plain array of raw values, so read
     * it directly instead of looking for {key, value} wrappers.
     */
    itemInUseValue(target) {
        if (!target)
            return 0;
        if (target.usingHeldItem === true)
            return 1;
        const raw = target.metadata?.[8];
        const value = Number(raw?.value ?? raw);
        return Number.isFinite(value) ? value : 0;
    }
    isShieldRaised(target) {
        // Hand-state bit 0x02 marks the OFFHAND as the active hand. Without it,
        // eating an apple or throwing a potion looked exactly like a shield block.
        return this.targetHasShield(target) && (this.itemInUseValue(target) & 2) !== 0;
    }
    /** Axe only to break a raised shield; the sword stays the combo weapon. */
    shouldUseAxe(target) {
        if (this.config.axeOnShield === false)
            return false;
        return this.isShieldRaised(target);
    }
    isHoldingAxe(target) {
        const name = String(target?.heldItem?.name || '');
        return name.endsWith('_axe');
    }
    isDrawingBow(target) {
        const name = String(target?.heldItem?.name || '');
        return (name === 'bow' || name === 'crossbow') && this.itemInUseValue(target) > 0;
    }
    isCritFalling(target) {
        const velocityY = Number(target?.velocity?.y);
        // Other players' onGround is often undefined, so only an explicit true
        // rules out an incoming crit jump.
        return target?.onGround !== true && Number.isFinite(velocityY) && velocityY < -0.08;
    }
    /**
     * Raise the offhand shield for the threats it actually stops: axe swings,
     * incoming crit jumps and bow shots. Blocking is a short, timed action so it
     * never turns into permanent passive blocking.
     */
    async tryDefensiveShield(target, distance) {
        if (this.config.defensiveShield === false || !target?.position)
            return false;
        // The offhand belongs to the totem at critical health; do not swap it back
        // to a shield for a routine block and disarm the life-save.
        if ((this.bot.health ?? 20) <= (this.inventory.config.totemHealth ?? 2))
            return false;
        const meleeThreat = distance <= (this.config.defensiveDistance ?? 4.2) &&
            (this.isHoldingAxe(target) || this.isCritFalling(target));
        const bowThreat = distance <= (this.config.bowBlockDistance ?? 24) && this.isDrawingBow(target);
        if (this.config.debugThreats === true && (meleeThreat || bowThreat) && now() - (this.lastThreatLogAt || 0) > 3000) {
            this.lastThreatLogAt = now();
            this.bot.emit('botInfo', `SMP: threat axe=${this.isHoldingAxe(target)} crit=${this.isCritFalling(target)} ` +
                `bow=${this.isDrawingBow(target)} d=${distance.toFixed(1)} ` +
                `lock=${this.inventory.handUseLockOwner} eat=${this.healing.isEating} util=${this.utility.busy}`);
        }
        if (this.healing.isEating || this.utility.busy || this.inventory.handUseLockOwner)
            return false;
        if (now() - this.lastShieldRaiseAt < (this.config.shieldCooldownMs ?? 1200))
            return false;
        if (!meleeThreat && !bowThreat)
            return false;
        this.lastShieldRaiseAt = now();
        this.step = 'shield';
        try {
            if (!await this.inventory.equipShield())
                return false;
            await this.combat.humanize.lookAt(this.combat.predictedEye(target, 0.05), true, { target, action: 'smp-shield' });
            this.bot.activateItem(true);
            await sleep(this.config.shieldRaiseMs ?? 380);
            this.bot.emit('botInfo', `SMP: shield block (${meleeThreat ? 'melee threat' : 'bow shot'})`);
            return true;
        }
        catch (error) {
            this.bot.emit('botWarning', `SMP shield block failed: ${error.message}`);
            return false;
        }
        finally {
            try {
                this.bot.deactivateItem();
            }
            catch (_) { /* already lowered */ }
            this.step = 'idle';
        }
    }
    /** Cobweb at the opponent's feet up close; bow when they run or heal far. */
    async tryTrapAndRanged(target, distance) {
        if (!target?.position)
            return false;
        if (distance <= (this.config.trapDistance ?? 3.4) && now() - this.lastTrapAt >= (this.config.trapCooldownMs ?? 1400)) {
            if (this.utility.isTargetWebbed(target))
                return false; // combat crits the webbed target
            this.step = 'cobweb';
            const placed = await this.utility.tryCobweb(target);
            this.step = 'idle';
            if (placed) {
                this.lastTrapAt = now();
                this.bot.emit('botInfo', 'SMP: cobweb trap attempted at opponent feet');
                return true;
            }
        }
        const bowMin = this.config.bowMinDistance ?? 4;
        const bowMax = this.config.bowMaxDistance ?? 32;
        if (distance >= bowMin && distance <= bowMax) {
            this.step = 'bow';
            const fired = await this.ranged.tryCombat(target, distance);
            this.step = 'idle';
            if (fired)
                return true;
        }
        return false;
    }
    /**
     * Post-totem recovery: shield (or apples) back to the offhand, re-splash the
     * buffs, eat an apple, and pearl out if the opponent is still on top of us.
     */
    async handleTotemPop() {
        if (this.config.totemRecovery === false || this.totemRecoveryBusy)
            return false;
        this.totemRecoveryBusy = true;
        this.inventory.recoveringFromTotem = true;
        this.step = 'totem-recovery';
        try {
            if (!await this.inventory.equipShield()) {
                const gap = this.healing.gapItem();
                if (gap)
                    await this.bot.equip(gap, 'off-hand');
            }
            this.bot.emit('botInfo', 'SMP: totem popped, recovering offhand and buffs');
            await this.healing.useBuffForRecovery('strength', ['strength']);
            await this.healing.useBuffForRecovery('speed', ['swiftness', 'speed']);
            await this.healing.useBuffForRecovery('fire_resistance', ['fire_resistance', 'fire resistance']);
            await this.healing.eatGapple(null, { emergency: true });
            const target = this.combat.target;
            const distance = target ? entityDistance(this.bot, target) : Infinity;
            if (target && distance <= (this.config.recoveryPearlDistance ?? 3.5) &&
                (this.bot.health ?? 20) <= (this.config.recoveryPearlHealth ?? 8)) {
                await this.combat.tryEscapePearl(target, { force: true, reason: 'smp-totem-recovery' });
            }
            return true;
        }
        catch (error) {
            this.bot.emit('botWarning', `SMP totem recovery failed: ${error.message}`);
            return false;
        }
        finally {
            this.totemRecoveryBusy = false;
            this.inventory.recoveringFromTotem = false;
            this.step = 'idle';
        }
    }
}
exports.SmpController = SmpController;
