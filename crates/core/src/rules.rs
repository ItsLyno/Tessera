//! Which files of an MO2 instance are part of a modpack. What the game and its frameworks generate
//! and which files hold settings is the game's ([`crate::games::Game`]); MO2's own rules are here.

use serde::Deserialize;

use crate::games::Glob;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    runtime: Vec<Glob>,
    settings: Vec<Glob>,
    private_profile_files: Vec<Glob>,
}

impl Rules {
    /// True for files the game, its frameworks or MO2 regenerate at runtime: they never ship.
    /// `path` is relative to a mod folder (= the game folder), with `/`.
    pub fn is_generated(&self, path: &str) -> bool {
        self.runtime.iter().any(|g| g.matches(path))
    }

    /// True for files that hold settings: the ones a player changes, in game or by hand, inside a
    /// mod. Through MO2's virtual file system the game writes new files to `overwrite/`, but rewrites
    /// files that already exist in a mod in place, so a shipped config the player changed differs
    /// from the package without the mod being damaged. [`crate::verify`] reports such files apart
    /// from damage, and a repair keeps them.
    pub fn is_settings(&self, path: &str) -> bool {
        is_hashed(path) && self.settings.iter().any(|g| g.matches(path))
    }

    /// True for files of `profiles/<profile>/` that are the author's own and stay out of the base
    /// package (`rel` is relative to the profile folder): `modlist.txt` (the manifest defines the load
    /// order), profile-local `saves/`, logs, and what the game keeps there per machine.
    pub fn is_private_profile_file(&self, rel: &str) -> bool {
        let p = rel.to_ascii_lowercase();
        p == "modlist.txt"
            || p.starts_with("saves/")
            || p.ends_with(".log")
            || self.private_profile_files.iter().any(|g| g.matches(&p))
    }
}

/// True for files whose content identifies a mod package.
///
/// MO2 rewrites `meta.ini` on its own (update checks store
/// `lastNexusQuery`, `nexusLastModified`, …). Hashing it would repack and
/// re-upload a multi-gigabyte mod whenever MO2 checked Nexus. It is still
/// shipped, just not part of the package identity.
pub fn is_hashed(path: &str) -> bool {
    !path.eq_ignore_ascii_case("meta.ini")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> &'static Rules {
        &crate::games::cyberpunk().rules
    }

    #[test]
    fn generated_files() {
        for p in [
            "r6/cache/final.redscripts",
            "r6/cache/final.redscripts.bk",
            "R6/Cache/modded/MO_REDmod_load_order.txt",
            "r6/logs/redscript_rCURRENT.log",
            "red4ext/logs/red4ext-2026-01-01.log",
            "red4ext/plugins/TweakXL/TweakXL.log",
            "bin/x64/plugins/cyber_engine_tweaks/cyber_engine_tweaks.log",
            "bin/x64/plugins/cyber_engine_tweaks/mods/AppearanceMenuMod/AppearanceMenuMod.log",
            "archive/pc/mod/modlist.txt",
            "tools/redmod/bin/REDmodLog.txt",
            "bin/x64/plugins/AdvancedCrashReporter/engine-names.cache",
            "bin/x64/plugins/AdvancedCrashReporter/engine-functions.cache",
            "bin/x64/plugins/AdvancedCrashReporter/mod-inventory.txt",
            "bin/x64/plugins/AdvancedCrashReporter/reports/20261004-155731-crash-tid9188-01.txt",
            "bin/x64/plugins/AdvancedCrashReporter/reports/watch/watch-00.txt",
            "r6/storages/RedIMGRetriever/5a11629badbcc0b9.bin",
            "r6/storages/RedscriptConfigFramework/TraumaTeam.cached.json",
            "r6/storages/RedscriptConfigFramework/CombatEvolved.defaults.json",
            "r6/storages/LynoEconomy/items.tsv",
            "bin/x64/plugins/address_library/version-844424935426776.bin",
            "red4ext/plugins/UltraTool/sector_bounds.cache",
            "red4ext/plugins/UltraTool/light_decisions.cache",
        ] {
            assert!(rules().is_generated(p), "{p}");
        }
        for p in [
            "archive/pc/mod/basegame_x.archive",
            "r6/scripts/mod/a.reds",
            "r6/tweaks/mod.yaml",
            "red4ext/plugins/mod_settings/user.ini",
            "bin/x64/plugins/cyber_engine_tweaks/bindings.json",
            "bin/x64/plugins/cyber_engine_tweaks/mods/AppearanceMenuMod/db.sqlite3",
            "r6/storages/RedscriptConfigFramework/TraumaTeam.json",
            "meta.ini",
            "bin/x64/plugins/AdvancedCrashReporter.asi",
            "bin/x64/plugins/AdvancedCrashReporter/config.ini",
            "red4ext/plugins/Codeware/Persistent/ScriptableServiceContainer.dat",
        ] {
            assert!(!rules().is_generated(p), "{p}");
        }
    }

    #[test]
    fn settings_files() {
        for p in [
            "bin/x64/plugins/cyber_engine_tweaks/bindings.json",
            "bin/x64/plugins/cyber_engine_tweaks/mods/AppearanceMenuMod/db.sqlite3",
            "red4ext/plugins/mod_settings/user.ini",
            "engine/config/platform/pc/ultra.INI",
            "red4ext/plugins/Codeware/Persistent/ScriptableServiceContainer.dat",
        ] {
            assert!(rules().is_settings(p), "{p}");
        }
        for p in ["archive/pc/mod/a.archive", "r6/tweaks/mod.yaml", "archive/pc/mod/a.archive.xl", "bin/x64/x.dll", "meta.ini", "init.lua"] {
            assert!(!rules().is_settings(p), "{p}");
        }
    }

    #[test]
    fn witcher3_files() {
        let w = &crate::games::witcher3().rules;
        for p in ["content/content0/x64.final.redscripts", "bin/x64_dx12/ReShade.log"] {
            assert!(w.is_generated(p), "{p}");
        }
        for p in [
            "mods/mod0000_MergedFiles/content/scripts/game/player/r4Player.ws",
            "mods/modFoo/content/blob0.bundle",
            "content/content0/scripts/game/r4Game.ws",
            "bin/config/r4game/user_config_matrix/pc/dx12filelist.txt",
        ] {
            assert!(!w.is_generated(p), "{p}");
        }
        for p in [
            "bin/config/r4game/user_config_matrix/pc/dx11filelist.txt",
            "bin/config/r4game/user_config_matrix/pc/DX12FileList.txt",
            "bin/config/base/rendering.ini",
            "bin/x64_dx12/ReShade.ini",
        ] {
            assert!(w.is_settings(p), "{p}");
        }
        for p in [
            "bin/config/r4game/user_config_matrix/pc/modFriendlyHUD.xml",
            "mods/modFoo/content/blob0.bundle",
            "mods/modFoo/content/en.w3strings",
            "dlc/dlcFoo/content/metadata.store",
        ] {
            assert!(!w.is_settings(p), "{p}");
        }
        for p in ["user.settings", "DX12User.settings", "input.settings", "modlist.txt"] {
            assert!(w.is_private_profile_file(p), "{p}");
        }
        assert!(!w.is_private_profile_file("settings.ini"));
    }

    #[test]
    fn meta_ini_is_not_hashed() {
        assert!(!is_hashed("meta.ini"));
        assert!(is_hashed("archive/pc/mod/meta.ini"));
        assert!(is_hashed("archive/pc/mod/x.archive"));
    }

    #[test]
    fn private_profile_files() {
        for p in ["modlist.txt", "UserSettings.json", "saves/ManualSave-1/sav.dat"] {
            assert!(rules().is_private_profile_file(p), "{p}");
        }
        for p in ["settings.ini", "plugins.txt", "archives.txt"] {
            assert!(!rules().is_private_profile_file(p), "{p}");
        }
    }
}
