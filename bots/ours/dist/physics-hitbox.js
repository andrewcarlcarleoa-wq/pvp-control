"use strict";
/**
 * Fix for PrismarineJS/mineflayer#3911 ("glued to a one-block step" on 1.21.11).
 *
 * prismarine-physics defaults to playerHalfWidth = 0.3 (a double), while the
 * game uses the float 0.6F, so the server's half-width is
 * Math.fround(0.6) / 2 = 0.30000001192092896. Standing flush against a block,
 * the server's box overlaps the block by ~1.2e-8 and every jump is rejected
 * with a position correction that also clears onGround, so the next jump never
 * starts. The issue's `/attribute <bot> minecraft:scale base set 0.9999999`
 * workaround shrinks the server box; matching the float width fixes the client
 * instead and needs no operator command.
 *
 * New bot code is written in TypeScript and compiled to dist/ (see tsconfig).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.LEGACY_PLAYER_HALF_WIDTH = exports.VANILLA_PLAYER_HALF_WIDTH = void 0;
exports.needsPhysicsHitboxFix = needsPhysicsHitboxFix;
exports.applyPhysicsHitboxFix = applyPhysicsHitboxFix;
exports.VANILLA_PLAYER_HALF_WIDTH = Math.fround(0.6) / 2;
exports.LEGACY_PLAYER_HALF_WIDTH = 0.3;
/** True when the physics engine still uses the imprecise double width. */
function needsPhysicsHitboxFix(halfWidth) {
    return halfWidth !== exports.VANILLA_PLAYER_HALF_WIDTH;
}
/**
 * Apply the float-accurate width. Returns the applied width, or null when the
 * bot has no physics object (e.g. before spawn).
 */
function applyPhysicsHitboxFix(bot) {
    if (!bot.physics)
        return null;
    bot.physics.playerHalfWidth = exports.VANILLA_PLAYER_HALF_WIDTH;
    return bot.physics.playerHalfWidth ?? null;
}
