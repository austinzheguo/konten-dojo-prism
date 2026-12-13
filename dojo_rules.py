"""Explicit engine rules. Old snapshots used the simulator's Tenhou default."""
import riichienv


def make_env(game_mode, seed, ruleset):
    if ruleset == "mjsoul":
        rule = riichienv.GameRule.default_mjsoul()
    elif ruleset == "tenhou":
        rule = riichienv.GameRule.default_tenhou()
    else:
        raise ValueError("不支持的对局规则")
    return riichienv.RiichiEnv(game_mode=game_mode, seed=int(seed), rule=rule)
