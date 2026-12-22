//! Author builds a release, a user installs it over HTTP, the author
//! changes one mod, the user updates and downloads only that mod.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use lyno_core::author::{adopt, pending, Pending};
use lyno_core::download::Downloader;
use lyno_core::games;
use lyno_core::install::{state_path, Event, Installer};
use lyno_core::manifest::{About, Manifest};
use lyno_core::meta::ModMeta;
use lyno_core::mo2::Instance;
use lyno_core::modlist::{Entry, EntryState, ModList};
use lyno_core::package::PackOptions;
use lyno_core::plan::{plan, set_enabled, Action};
use lyno_core::publish::{build, check_published, preflight, BuildOptions, ModInfo};
use lyno_core::release::{promote, publish, release_tag, Channel, Host, PublishOptions};
use lyno_core::state::State;
use lyno_core::wizard::{self, Answers, Choice, Item, Page, Pick, Question, Setup};

// Installed meta.ini is stamped from the manifest; compare payload files.
fn mod_tree_hash(path: &Path) -> lyno_core::Result<lyno_core::tree::TreeHash> {
    lyno_core::tree::tree_hash_with(path, &lyno_core::rules::is_hashed)
}
use lyno_core::verify::{mark, verify, Problem};

fn write(root: &Path, rel: &str, data: &[u8]) {
    let p = root.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, data).unwrap();
}

/// Incompressible bytes, so packages really get split into parts.
fn noise(len: usize, seed: u32) -> Vec<u8> {
    let mut x = seed.wrapping_mul(2654435761) | 1;
    (0..len)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            x as u8
        })
        .collect()
}

fn author_instance(root: &Path) {
    write(root, "ModOrganizer.exe", b"MZ fake");
    write(root, "portable.txt", b"");
    write(
        root,
        "ModOrganizer.ini",
        b"[General]\r\ngamePath=@ByteArray(D:/Author/Cyberpunk 2077)\r\n\r\n[Geometry]\r\nMainWindow_geometry=@ByteArray(\\x1)\r\n",
    );
    write(root, "plugins/old_plugin.py", b"# dropped in v2");
    write(root, "plugins/__pycache__/old_plugin.cpython-312.pyc", b"bytecode");
    write(root, ".pnpm-store/v11/index.db", b"not MO2");
    write(root, "profiles/LYNO/settings.ini", b"[General]\r\nLocalSettings=false\r\n");
    write(root, "profiles/LYNO/UserSettings.json", b"author's graphics");
    write(root, "profiles/LYNO/saves/ManualSave-1/sav.dat", b"author's save");
    write(root, "profiles/LYNO/modlist.txt", b"# x\r\n+REDmod Thing\r\n-Extras_separator\r\n+Archive Mod\r\n+CET\r\n-Core_separator\r\n*DLC: EP1\r\n");
    write(root, "profiles/Private/modlist.txt", b"+Secret\r\n");
    write(root, "downloads/cet.zip", b"not shipped");
    write(root, "overwrite/r6/cache/x", b"not shipped");
    // The separator color as MO2 writes it: #0393e1.
    write(root, "mods/Core_separator/meta.ini", br"[General]
color=@Variant(\0\0\0\x43\x1\xff\xff\x3\x3\x93\x93\xe1\xe1\0\0)
[LYNO]
core=true
");
    std::fs::create_dir_all(root.join("mods/Extras_separator")).unwrap();
    write(root, "mods/CET/meta.ini", b"[General]\nmodid=107\nversion=1.35\ngameName=cyberpunk2077\n");
    write(root, "mods/CET/bin/x64/plugins/cyber_engine_tweaks.asi", &noise(300_000, 1));
    write(root, "mods/CET/bin/x64/plugins/cyber_engine_tweaks/bindings.json", b"{\"overlay\": \"F1\"}");
    write(root, "mods/Archive Mod/meta.ini", b"[General]\nmodid=555\nversion=2.0\n[LYNO]\noptional=true\n");
    write(root, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 2));
    write(root, "mods/Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am/settings.json", b"author v1");
    write(root, "mods/Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am/presets.json", b"presets v1");
    write(root, "mods/REDmod Thing/meta.ini", b"[General]\nmodid=777\n");
    write(root, "mods/REDmod Thing/mods/Thing/info.json", b"{\"name\":\"Thing\"}");
}

/// Static file server with Range support. Returns base URL and a request log
/// (`name`, or `name@start` for a Range request).
fn serve(dir: PathBuf) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log2 = log.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            let mut start = 0usize;
            let mut body_len = 0u64;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    body_len = v.trim().parse().unwrap();
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                    start = v.trim().trim_end_matches('-').parse().unwrap();
                }
            }
            std::io::copy(&mut (&mut reader).take(body_len), &mut std::io::sink()).unwrap();
            let name = request.split_whitespace().nth(1).unwrap().trim_start_matches('/').to_owned();
            log2.lock().unwrap().push(if start > 0 { format!("{name}@{start}") } else { name.clone() });
            match std::fs::read(dir.join(&name)) {
                Ok(data) => {
                    let body = &data[start..];
                    let status = if start > 0 { "206 Partial Content" } else { "200 OK" };
                    write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                    if !request.starts_with("HEAD ") {
                        stream.write_all(body).unwrap();
                    }
                }
                Err(_) => {
                    write!(stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                }
            }
        }
    });
    (format!("http://{addr}"), log)
}

fn options(version: &str, base_url: &str, out: &Path, previous: Option<Manifest>) -> BuildOptions {
    BuildOptions {
        game: games::cyberpunk(),
        name: "LYNO//HARDWIRED".into(),
        profile: "LYNO".into(),
        build_version: version.into(),
        game_version: "2.31".into(),
        mo2_version: "2.5.2".into(),
        mo2_source: None,
        base_url: base_url.into(),
        out_dir: out.to_path_buf(),
        previous,
        changelog: vec![],
        pack: PackOptions { part_size: 100 * 1024, zstd_level: 1 },
        hash_cache: true,
        cancel: None,
        about: None,
    }
}

/// Stands in for `gh release upload`: `out/` is the author's local staging
/// folder, `release` is what the server hosts (assets of every release).
fn upload(out: &lyno_core::publish::BuildOutput, release: &Path) {
    std::fs::create_dir_all(release).unwrap();
    for a in &out.assets {
        std::fs::copy(&a.path, release.join(&a.file_name)).unwrap();
    }
}

fn try_install(user: &Instance, manifest: &Manifest) -> (Vec<Action>, lyno_core::Result<()>) {
    let state = State::load(&state_path(user)).unwrap();
    let current = ModList::load(&user.modlist_path("LYNO")).unwrap_or_default();
    let p = plan(manifest, &state, &current);
    let actions = p.actions.clone();
    let mut events = Vec::new();
    let result = Installer { inst: user, game: games::cyberpunk(), manifest, downloader: &Downloader::new(), cancel: &AtomicBool::new(false) }
        .apply(&p, &mut |e| events.push(e));
    if result.is_ok() {
        assert!(matches!(events.last(), Some(Event::Done)));
        let Some(Event::Bytes { done, total }) = events.iter().rev().find(|e| matches!(e, Event::Bytes { .. })) else {
            panic!("{events:?}")
        };
        assert_eq!(done, total, "progress ends at 100%");
    }
    (actions, result)
}

fn install(user: &Instance, manifest: &Manifest) -> Vec<Action> {
    let (actions, result) = try_install(user, manifest);
    result.unwrap();
    actions
}

/// What a build warns about from the mod list and `meta.ini` files alone shows
/// before packing, which takes hours for a real build; the build itself warns
/// the same.
#[test]
fn preflight_warns_before_packing() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let out = tmp.path().join("out");
    author_instance(&author);
    assert_eq!(preflight(&author, games::cyberpunk(), "LYNO", "2.31", &out).unwrap(), Vec::<String>::new());

    write(&author, "mods/No Nexus/x.archive", b"x");
    write(&author, "mods/Mine/x.archive", b"x");
    write(&author, "mods/CET/meta.ini", b"[General]\nmodid=107\n[LYNO]\nrequires=[\"archive-mod\"]\n");
    let path = author.join("profiles/LYNO/modlist.txt");
    let mut list = ModList::load(&path).unwrap();
    list.entries.iter_mut().find(|e| e.name == "Archive Mod").unwrap().state = EntryState::Disabled;
    list.entries.splice(0..0, [Entry::enabled("No Nexus"), Entry::enabled("Gone")]);
    list.entries.extend([Entry::separator("LYNO USER MODS"), Entry::enabled("Mine")]);
    list.save(&path).unwrap();
    let warnings = preflight(&author, games::cyberpunk(), "LYNO", "2.31", &out).unwrap();
    assert_eq!(warnings.len(), 5, "{warnings:?}");
    for expected in [
        "under LYNO USER MODS are not shipped: Mine",
        "\"Gone\" is in modlist.txt but has no folder",
        "\"No Nexus\": no Nexus mod id",
        "\"CET\" requires archive-mod, which is switched off",
        "disabled optional mod(s) are not in the install wizard or Coop",
    ] {
        assert!(warnings.iter().any(|w| w.contains(expected)), "{expected}: {warnings:?}");
    }

    list.entries.iter_mut().find(|e| e.name == "Archive Mod").unwrap().state = EntryState::Enabled;
    list.save(&path).unwrap();
    let warnings = preflight(&author, games::cyberpunk(), "LYNO", "2.31", &out).unwrap();
    assert_eq!(warnings.len(), 3, "{warnings:?}");
    let built = build(&author, &options("1.0.0", "http://x", &out, None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap();
    assert_eq!(built.warnings, warnings);
}

/// A changed mod in the build lists which files differ from the published
/// package, settings apart: a mod the author didn't touch is usually a config
/// the game rewrote. The file records come with publishing (`adopt` of `out/`).
#[test]
fn repacked_mods_list_their_changed_files() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let out = tmp.path().join("out");
    author_instance(&author);
    let m1 = build(&author, &options("1.0.0", "http://x", &out, None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap().manifest;
    adopt(&Instance::new(&author), games::cyberpunk(), &m1, Some(&out)).unwrap();

    let am = "mods/Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am";
    write(&author, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 3));
    write(&author, "mods/Archive Mod/archive/pc/mod/b.archive", b"new");
    std::fs::remove_file(author.join(format!("{am}/presets.json"))).unwrap();
    write(&author, &format!("{am}/settings.json"), b"author v2");
    write(&author, &format!("{am}/new.ini"), b"a new setting ships too");
    write(&author, "mods/CET/bin/x64/plugins/cyber_engine_tweaks/bindings.json", b"{\"overlay\": \"F2\"}");
    let out2 = build(&author, &options("1.1.0", "http://x", &out, Some(m1)), &mut |_| ModInfo::default(), &mut |_| {}).unwrap();

    let files = |name: &str| out2.repacked.iter().find(|r| r.name == name).unwrap().files.clone().unwrap();
    let am = files("Archive Mod");
    assert_eq!(am.changed.sample, ["archive/pc/mod/a.archive"]);
    assert_eq!(am.added.sample, ["archive/pc/mod/b.archive"]);
    assert_eq!(am.missing.sample, ["bin/x64/plugins/cyber_engine_tweaks/mods/am/presets.json"]);
    assert_eq!(am.settings.sample, ["bin/x64/plugins/cyber_engine_tweaks/mods/am/settings.json", "bin/x64/plugins/cyber_engine_tweaks/mods/am/new.ini"]);
    let cet = files("CET");
    assert!(cet.changed.is_empty() && cet.added.is_empty() && cet.missing.is_empty(), "{cet:?}");
    assert_eq!(cet.settings.sample, ["bin/x64/plugins/cyber_engine_tweaks/bindings.json"]);
}

/// The author's own `Coop` MO2 profile says which mods are on in Coop; the profile itself never ships.
#[test]
fn build_records_what_the_authors_coop_profile_enables() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    author_instance(&author);
    let spec = |m: &Manifest, name: &str| m.mod_specs().find(|s| s.name == name).unwrap().coop;

    let none = build(&author, &options("1.0.0", "http://x", &tmp.path().join("out"), None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap().manifest;
    assert!(!none.has_coop(), "no Coop profile, no Coop in the build");

    // Archive Mod is not in the profile at all: off, as in MO2.
    write(&author, "profiles/Coop/modlist.txt", b"# x\r\n+REDmod Thing\r\n-Extras_separator\r\n+CET\r\n");
    let m = build(&author, &options("1.0.0", "http://x", &tmp.path().join("out"), None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap().manifest;
    assert!(m.has_coop());
    assert_eq!(
        [spec(&m, "CET"), spec(&m, "REDmod Thing"), spec(&m, "Archive Mod")],
        [Some(true), Some(true), Some(false)]
    );
    assert!(!m.base.parts.is_empty());
    assert!(
        lyno_core::publish::base_files(&author, games::cyberpunk(), "LYNO", None).unwrap().iter().all(|f| !f.path.starts_with("profiles/Coop")),
        "the Coop profile is made by the launcher"
    );
}

/// The Coop mod set travels in the manifest: the player's Coop profile has the author's mods on and
/// everything of their own off, while their usual profile stays as it was.
#[test]
fn players_get_the_authors_coop_set_without_their_own_mods() {
    use lyno_core::coop;
    use lyno_core::install::load_state;
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    write(&author, "profiles/Coop/modlist.txt", b"# x\r\n+CET\r\n-Extras_separator\r\n+REDmod Thing\r\n");
    let (base_url, _) = serve(release.clone());
    let mut no_info = |_: &ModMeta| ModInfo { author: None, title: None };
    let built = build(&author, &options("1.0.0", &base_url, &tmp.path().join("out"), None), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m = built.manifest;

    let user = Instance::new(tmp.path().join("user"));
    install(&user, &m);
    write(user.root(), "mods/Mine/x.archive", b"mine");
    let mut list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    list.entries.push(Entry::enabled("Mine"));
    list.save(&user.modlist_path("LYNO")).unwrap();
    assert!(!user.profile_dir("Coop").exists(), "the author's profile doesn't ship");

    coop::prepare(&user, &m, &load_state(&user, &m, &list).unwrap()).unwrap();
    let coop_list = ModList::load(&user.modlist_path("Coop")).unwrap();
    let on = |name: &str| coop_list.get(name).map(|e| e.state);
    assert_eq!(
        [on("CET"), on("REDmod Thing"), on("Archive Mod"), on("Mine")],
        [Some(EntryState::Enabled), Some(EntryState::Enabled), Some(EntryState::Disabled), Some(EntryState::Disabled)]
    );
    assert!(user.profile_dir("Coop").join("settings.ini").is_file());
    assert_eq!(ModList::load(&user.modlist_path("LYNO")).unwrap(), list, "their usual profile is untouched");
}

/// The author takes back a bad release: the launcher installs the older build
/// into their instance like an update, then a build of it packs nothing: every
/// package is in the older releases, only a manifest goes up. The author's
/// unreleased mod goes under LYNO USER MODS, out of the build.
#[test]
fn going_back_to_an_older_build_repacks_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let out = tmp.path().join("out");
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m1 = built.manifest;
    write(&author, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 7));
    let built = build(&author, &options("1.1.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m2 = built.manifest;

    // The author's launcher instance has 1.1.0 and a new mod for the next release.
    let inst = Instance::new(tmp.path().join("instance"));
    install(&inst, &m2);
    write(inst.root(), "mods/Unreleased/x.archive", b"wip");
    let mut list = ModList::load(&inst.modlist_path("LYNO")).unwrap();
    list.entries.insert(0, Entry::enabled("Unreleased"));
    list.save(&inst.modlist_path("LYNO")).unwrap();

    let actions = install(&inst, &m1);
    assert_eq!(actions, [Action::Update { id: "archive-mod".into(), from_folder: "Archive Mod".into() }]);
    let changes = pending(&inst, &m1).unwrap();
    assert!(changes.is_empty(), "{changes:?}");
    assert_eq!(changes.personal, ["Unreleased"]);

    let out = tmp.path().join("out-instance");
    let built = build(inst.root(), &options("1.2.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    assert_eq!(built.repacked, []);
    assert_eq!(built.assets, []);
    let packages = |m: &Manifest| m.mod_specs().map(|s| s.package.clone()).collect::<Vec<_>>();
    assert_eq!(packages(&built.manifest), packages(&m1));
}

/// The library shows a build by the card in its manifest; the author sets it once, later builds keep it.
#[test]
fn build_card_carries_over_to_the_next_release() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    author_instance(&author);
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let out = tmp.path().join("out");
    let about = About {
        description: Some("Night City, harder".into()),
        author: Some("Lyno".into()),
        cover: Some("https://example.com/cover.webp".into()),
    };
    let first = BuildOptions { about: Some(about.clone()), ..options("1.0.0", "http://localhost/r", &out, None) };
    let m1 = build(&author, &first, &mut no_info, &mut |_| {}).unwrap().manifest;
    assert_eq!(m1.about.as_ref(), Some(&about));

    let m2 = build(&author, &options("1.1.0", "http://localhost/r", &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap().manifest;
    assert_eq!(m2.about, Some(about));

    let json = serde_json::to_value(&m2).unwrap();
    assert_eq!(json["about"]["cover"], "https://example.com/cover.webp");
    let mut old = json.clone();
    old.as_object_mut().unwrap().remove("about");
    assert_eq!(Manifest::from_json(&old.to_string()).unwrap().about, None, "builds before the card still read");
}

/// The author puts the folder back to the installed build itself: a deleted build mod comes
/// back, an edited one (found by verify) gets the build's files, switches follow the build.
#[test]
fn going_back_to_the_installed_build_undoes_the_authors_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let out = tmp.path().join("out");
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap();
    upload(&built, &release);
    let m1 = built.manifest;

    let inst = Instance::new(tmp.path().join("instance"));
    install(&inst, &m1);
    let archive = "mods/Archive Mod/archive/pc/mod/a.archive";
    let shipped = std::fs::read(inst.root().join(archive)).unwrap();
    std::fs::remove_dir_all(inst.root().join("mods/CET")).unwrap();
    write(inst.root(), archive, b"edited");
    let path = inst.modlist_path("LYNO");
    let mut list = ModList::load(&path).unwrap();
    list.entries.iter_mut().find(|e| e.name == "Archive Mod").unwrap().state = EntryState::Disabled;
    list.save(&path).unwrap();

    lyno_core::install::mark_for_reset(&inst, &["archive-mod".into()]).unwrap();
    let state = State::load(&state_path(&inst)).unwrap();
    lyno_core::plan::as_published(&m1, &state, &ModList::load(&path).unwrap()).save(&path).unwrap();
    let mut actions = install(&inst, &m1);
    actions.sort_by_key(|a| format!("{a:?}"));
    assert_eq!(actions, [
        Action::Repair { id: "archive-mod".into(), from_folder: "Archive Mod".into() },
        Action::Repair { id: "cet".into(), from_folder: "CET".into() },
    ]);
    assert_eq!(std::fs::read(inst.root().join(archive)).unwrap(), shipped);
    assert!(inst.root().join("mods/CET/bin/x64/plugins/cyber_engine_tweaks.asi").is_file());
    assert_eq!(ModList::load(&path).unwrap().get("Archive Mod").unwrap().state, EntryState::Enabled);
}

/// A player switches to an older build and back to the fresh one: mods get that
/// build's files each way, their own mod stays, `state.json` follows the version.
#[test]
fn player_switches_between_builds() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let out = tmp.path().join("out");
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m1 = built.manifest;
    let old_archive = std::fs::read(author.join("mods/Archive Mod/archive/pc/mod/a.archive")).unwrap();
    write(&author, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 7));
    let new_archive = std::fs::read(author.join("mods/Archive Mod/archive/pc/mod/a.archive")).unwrap();
    let built = build(&author, &options("1.1.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m2 = built.manifest;

    let user = Instance::new(tmp.path().join("player"));
    install(&user, &m2);
    write(user.root(), "mods/Mine/x.archive", b"mine");
    let archive = |i: &Instance| std::fs::read(i.root().join("mods/Archive Mod/archive/pc/mod/a.archive")).unwrap();
    let version = |i: &Instance| State::load(&state_path(i)).unwrap().build_version;
    assert_eq!(archive(&user), new_archive);

    let update = || Action::Update { id: "archive-mod".into(), from_folder: "Archive Mod".into() };
    assert_eq!(install(&user, &m1), [update()]);
    assert_eq!((archive(&user), version(&user)), (old_archive, Some("1.0.0".into())));
    assert_eq!(install(&user, &m2), [update()]);
    assert_eq!((archive(&user), version(&user)), (new_archive, Some("1.1.0".into())));
    assert_eq!(std::fs::read(user.root().join("mods/Mine/x.archive")).unwrap(), b"mine");
}

/// The player removes optional build mods, in the launcher or in MO2: updates
/// leave them out until the player brings them back. Core mods stay.
#[test]
fn players_remove_optional_build_mods() {
    use lyno_core::install::{load_state, remove_mod, restore_mod};
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let out = tmp.path().join("out");
    let mut no_info = |_: &ModMeta| ModInfo { author: None, title: None };
    let m1 = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    upload(&m1, &release);
    let m1 = m1.manifest;
    let user = Instance::new(tmp.path().join("user"));
    install(&user, &m1);
    let up_to_date = |m: &Manifest| {
        let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
        plan(m, &load_state(&user, m, &list).unwrap(), &list).is_up_to_date()
    };

    remove_mod(&user, &m1, "redmod-thing").unwrap();
    assert!(!user.mods_dir().join("REDmod Thing").exists());
    assert!(ModList::load(&user.modlist_path("LYNO")).unwrap().get("REDmod Thing").is_none());
    assert!(up_to_date(&m1), "removing is not damage");
    assert!(remove_mod(&user, &m1, "cet").is_err(), "the build needs its core");

    // The author updates the removed mod: not for this player.
    write(&author, "mods/REDmod Thing/mods/Thing/info.json", b"{\"name\":\"Thing 2\"}");
    let m2 = build(&author, &options("1.1.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    upload(&m2, &release);
    let m2 = m2.manifest;
    assert!(install(&user, &m2).is_empty());
    assert!(!user.mods_dir().join("REDmod Thing").exists());

    // Deleted in MO2: the folder and its entry are gone.
    std::fs::remove_dir_all(user.mods_dir().join("Archive Mod")).unwrap();
    let mut list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    list.entries.retain(|e| e.name != "Archive Mod");
    list.save(&user.modlist_path("LYNO")).unwrap();
    assert!(up_to_date(&m2));
    assert!(State::load(&state_path(&user)).unwrap().removed.contains("archive-mod"));

    restore_mod(&user, "redmod-thing").unwrap();
    assert_eq!(install(&user, &m2), [Action::Install { id: "redmod-thing".into() }]);
    assert!(user.mods_dir().join("REDmod Thing/mods/Thing/info.json").is_file());
    let st = State::load(&state_path(&user)).unwrap();
    assert!(!st.removed.contains("redmod-thing") && st.removed.contains("archive-mod"));
}

fn choice(id: &str, mods: &[&str], image: Option<String>) -> Choice {
    Choice { id: id.into(), title: id.into(), description: String::new(), image, mods: mods.iter().map(|m| m.to_string()).collect(), default: false }
}

fn answer(question: &str, choice: &str) -> Answers {
    Answers { questions: [(question.to_string(), vec![choice.to_string()])].into(), ..Default::default() }
}

/// The author asks one question with a picture on each choice; the player answers before the
/// first install and gets only the picked choice's mod and the pictures, then changes the answer.
#[test]
fn install_wizard_picks_what_is_downloaded() {
    use lyno_core::install::load_state;
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, log) = serve(release.clone());
    let out = tmp.path().join("out");
    let picture = wizard::save_image(&author, b"JPEG archive").unwrap();
    let question = Question {
        id: "extras".into(),
        title: "Extras".into(),
        description: String::new(),
        pick: Pick::One,
        choices: vec![
            choice("archive", &["archive-mod"], Some(picture.clone())),
            choice("redmod", &["redmod-thing"], Some("lost.jpg".into())),
            choice("gone", &["gone"], None),
        ],
    };
    let draft = Setup { pages: vec![Page { title: "Extras".into(), description: String::new(), items: vec![Item::Question(question)] }], ..Default::default() };
    wizard::save_draft(&author, &draft).unwrap();
    let warnings = preflight(&author, games::cyberpunk(), "LYNO", "2.31", &out).unwrap();
    assert!(warnings.iter().any(|w| w.contains("gone is not in the build")), "{warnings:?}");
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap();
    assert_eq!(built.warnings.len(), warnings.len() + 1, "{:?}", built.warnings);
    assert!(built.warnings.iter().any(|w| w.contains("picture lost.jpg")), "{:?}", built.warnings);
    upload(&built, &release);
    let m = built.manifest;
    let setup = m.setup.as_ref().unwrap();
    assert_eq!(setup.questions().next().unwrap().choices.len(), 2);

    let user = Instance::new(tmp.path().join("user"));
    let images = wizard::images(&user, &Downloader::new(), setup).unwrap();
    assert_eq!(images.len(), 1, "a picture gone from the author's disk leaves its choice without one");
    assert!(images[&picture].starts_with("data:image/jpeg;base64,"));

    let mut state = State::load(&state_path(&user)).unwrap();
    let mut list = ModList::default();
    let picks = answer("extras", "redmod");
    wizard::apply(&m, &mut state, &mut list, &picks).unwrap();
    state.save(&state_path(&user)).unwrap();
    log.lock().unwrap().clear();
    install(&user, &m);
    assert!(!user.mods_dir().join("Archive Mod").exists());
    assert!(!log.lock().unwrap().iter().any(|r| r.starts_with("archive-mod")), "{:?}", log.lock().unwrap());
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(list.get("REDmod Thing").unwrap().state, EntryState::Enabled);

    let mut state = load_state(&user, &m, &list).unwrap();
    assert_eq!(wizard::current(&m, &state, &list).questions, picks.questions);
    let mut list = list;
    wizard::apply(&m, &mut state, &mut list, &answer("extras", "archive")).unwrap();
    state.save(&state_path(&user)).unwrap();
    list.save(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(install(&user, &m), [Action::Install { id: "archive-mod".into() }]);
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(list.get("Archive Mod").unwrap().state, EntryState::Enabled);
    assert_eq!(list.get("REDmod Thing").unwrap().state, EntryState::Disabled, "not picked stays installed, switched off");
}

const HUD_CONFIG: &str = r#"<config><moduleName>HUD</moduleName>
  <requiredInstallFiles><folder source="Core" destination="" /></requiredInstallFiles>
  <installSteps order="Explicit"><installStep name="Look"><optionalFileGroups>
    <group name="Color" type="SelectExactlyOne"><plugins order="Explicit">
      <plugin name="Red"><description>red</description><image path="fomod/red.png" />
        <files><folder source="Red" destination="" /></files><typeDescriptor><type name="Optional" /></typeDescriptor></plugin>
      <plugin name="Blue"><description>blue</description>
        <files><folder source="Blue" destination="" /></files><typeDescriptor><type name="Optional" /></typeDescriptor></plugin>
    </plugins></group>
  </optionalFileGroups></installStep></installSteps></config>"#;

fn hud_zip() -> Vec<u8> {
    let mut buf = std::io::Cursor::new(Vec::new());
    let mut w = zip::ZipWriter::new(&mut buf);
    let files: [(&str, &[u8]); 5] = [
        ("fomod/ModuleConfig.xml", HUD_CONFIG.as_bytes()),
        ("fomod/red.png", b"PNG"),
        ("Core/r6/scripts/hud.reds", b"hud core"),
        ("Red/archive/pc/mod/hud.archive", b"red hud"),
        ("Blue/archive/pc/mod/hud.archive", b"blue hud"),
    ];
    for (name, data) in files {
        w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap();
    buf.into_inner()
}

fn hud_choice(color: &str) -> String {
    use lyno_core::fomod::{encode_saved, SavedGroup, SavedStep};
    encode_saved(&[SavedStep { step: "Look".into(), groups: vec![SavedGroup { group: "Color".into(), plugins: vec![color.into()] }] }])
}

/// A mod with a FOMOD installer ships as its archive: each player's launcher unpacks it by their
/// choice, the author's by default. Another choice installs it again; the integrity check
/// compares the folder with what was unpacked, not with the archive.
#[test]
fn players_pick_fomod_options_of_build_mods() {
    use lyno_core::install::load_state;
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    write(&author, "downloads/HUD-1-1.zip", &hud_zip());
    write(&author, "mods/HUD/meta.ini", format!("[General]\nmodid=9\ninstallationFile=HUD-1-1.zip\n[LYNO]\nfomod={}\n", hud_choice("Red")).as_bytes());
    write(&author, "mods/HUD/r6/scripts/hud.reds", b"hud core");
    write(&author, "mods/HUD/archive/pc/mod/hud.archive", b"red hud");
    let list = std::fs::read_to_string(author.join("profiles/LYNO/modlist.txt")).unwrap();
    write(&author, "profiles/LYNO/modlist.txt", list.replace("+REDmod Thing", "+HUD\r\n+REDmod Thing").as_bytes());
    let items = vec![Item::Fomod { mod_id: "hud".into() }, Item::Fomod { mod_id: "archive-mod".into() }];
    let draft = Setup { pages: vec![Page { title: "HUD".into(), description: String::new(), items }], ..Default::default() };
    wizard::save_draft(&author, &draft).unwrap();
    assert_eq!(lyno_core::author::fomod_mods(&Instance::new(&author), games::cyberpunk()).unwrap(), ["HUD"], "the mods the editor offers");

    let (base_url, _) = serve(release.clone());
    let out = tmp.path().join("out");
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap();
    assert_eq!(built.warnings.len(), 1, "{:?}", built.warnings);
    assert!(built.warnings[0].contains("\"Archive Mod\": players can't pick its FOMOD options"), "{:?}", built.warnings);
    upload(&built, &release);
    let m = built.manifest;
    assert_eq!(m.schema, lyno_core::manifest::SCHEMA_FOMOD);
    assert_eq!(m.setup.as_ref().unwrap().fomod_mods().collect::<Vec<_>>(), ["hud"], "a mod without its archive ships as installed");
    let hud = m.mod_specs().find(|s| s.id == "hud").unwrap();
    assert_eq!(hud.fomod.as_ref().unwrap().default, Some(hud_choice("Red")));

    let user = Instance::new(tmp.path().join("user"));
    let (installer, images) = wizard::fomod_config(&user, &Downloader::new(), hud).unwrap();
    assert_eq!(installer.outline().steps[0].groups[0].plugins[1].name, "Blue", "the wizard asks before the archive is downloaded");
    assert_eq!(images["fomod/red.png"], "data:image/png;base64,UE5H");
    let mut state = State::default();
    let mut picks = Answers::default();
    picks.fomod.insert("hud".into(), hud_choice("Blue"));
    wizard::apply(&m, &mut state, &mut ModList::default(), &picks).unwrap();
    state.save(&state_path(&user)).unwrap();
    install(&user, &m);
    let folder = user.mods_dir().join("HUD");
    assert_eq!(std::fs::read(folder.join("archive/pc/mod/hud.archive")).unwrap(), b"blue hud");
    assert_eq!(std::fs::read(folder.join("r6/scripts/hud.reds")).unwrap(), b"hud core");
    assert!(!folder.join("source.zip").exists() && !folder.join("fomod").exists());
    let intact = |user: &Instance| {
        let state = State::load(&state_path(user)).unwrap();
        let report = lyno_core::verify::verify(user, games::cyberpunk(), &state, &AtomicBool::new(false), &mut |_| {}).unwrap();
        assert_eq!(report.damaged, vec![], "the folder is what the choice unpacked");
    };
    intact(&user);

    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    let mut state = load_state(&user, &m, &list).unwrap();
    assert_eq!(wizard::current(&m, &state, &list).fomod["hud"], hud_choice("Blue"));
    picks.fomod.insert("hud".into(), hud_choice("Red"));
    wizard::apply(&m, &mut state, &mut list.clone(), &picks).unwrap();
    state.save(&state_path(&user)).unwrap();
    assert_eq!(install(&user, &m), [Action::Update { id: "hud".into(), from_folder: "HUD".into() }]);
    assert_eq!(std::fs::read(folder.join("archive/pc/mod/hud.archive")).unwrap(), b"red hud");
    intact(&user);
    assert!(install(&user, &m).is_empty(), "the same choice is no update");

    // The author's own instance: the folder is their install, the published package is the archive.
    lyno_core::author::adopt(&Instance::new(&author), games::cyberpunk(), &m, Some(&out)).unwrap();
    intact(&Instance::new(&author));
}

/// The author renames a separator (MO2 keeps one by its title): the old one
/// leaves the player's list and `mods/`, it doesn't turn into the player's.
/// Also for a player whose launcher installed the build before separators
/// were recorded: the saved manifest of the installed build names them.
#[test]
fn renamed_build_separator_goes_away() {
    use lyno_core::install::{installed_manifest_path, load_state};
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let out = tmp.path().join("out");
    let mut no_info = |_: &ModMeta| ModInfo { author: None, title: None };
    let m1 = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    upload(&m1, &release);
    let m1 = m1.manifest;
    let user = Instance::new(tmp.path().join("user"));
    install(&user, &m1);
    let st = State::load(&state_path(&user)).unwrap();
    assert_eq!(st.separators.iter().collect::<Vec<_>>(), ["Core_separator", "Extras_separator"]);

    // As an older launcher left it: no record of separators, the installed manifest saved.
    State { separators: Default::default(), ..st }.save(&state_path(&user)).unwrap();
    std::fs::write(installed_manifest_path(&user), serde_json::to_string(&m1).unwrap()).unwrap();
    // The player's own separator and mod, in their section.
    let list_path = user.modlist_path("LYNO");
    let text = std::fs::read_to_string(&list_path).unwrap();
    let text = text.replacen('\n', "\n+My Mod\r\n-My Stuff_separator\r\n-LYNO USER MODS_separator\r\n", 1);
    std::fs::write(&list_path, text).unwrap();
    write(&user.mods_dir(), "My Mod/archive/pc/mod/mine.archive", b"mine");
    std::fs::create_dir_all(user.mods_dir().join("My Stuff_separator")).unwrap();

    std::fs::rename(author.join("mods/Extras_separator"), author.join("mods/10 - Extras - Optional_separator")).unwrap();
    let list = std::fs::read_to_string(author.join("profiles/LYNO/modlist.txt")).unwrap();
    write(&author, "profiles/LYNO/modlist.txt", list.replace("-Extras_separator", "-10 - Extras - Optional_separator").as_bytes());
    let m2 = build(&author, &options("1.1.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    upload(&m2, &release);
    let m2 = m2.manifest;
    let current = ModList::load(&list_path).unwrap();
    // What the launcher does before planning an update.
    load_state(&user, &m2, &current).unwrap();
    install(&user, &m2);

    let list = ModList::load(&list_path).unwrap();
    let names: Vec<&str> = list.entries.iter().map(|e| e.name.as_str()).collect();
    assert!(!names.contains(&"Extras_separator"), "{names:?}");
    assert!(names.contains(&"10 - Extras - Optional_separator"));
    assert!(names.contains(&"My Stuff_separator") && names.contains(&"My Mod"), "the player's stay");
    assert!(!user.mods_dir().join("Extras_separator").exists());
    assert!(user.mods_dir().join("10 - Extras - Optional_separator").is_dir());
    assert!(user.mods_dir().join("My Stuff_separator").is_dir());
    let st = State::load(&state_path(&user)).unwrap();
    assert!(st.separators.contains("10 - Extras - Optional_separator") && !st.separators.contains("Extras_separator"));
}

/// A download fails halfway through a first install (here: an asset is
/// missing; a lost connection that outlasts the retries ends the same way).
/// What was complete is installed, what was downloaded stays, and the next
/// run continues instead of starting over.
#[test]
fn interrupted_install_resumes() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, requests) = serve(release.clone());
    let mut no_info = |_: &lyno_core::meta::ModMeta| ModInfo { author: None, title: None };
    let out = build(&author, &options("1.0.0", &base_url, &tmp.path().join("out"), None), &mut no_info, &mut |_| {}).unwrap();
    upload(&out, &release);
    let m = out.manifest;

    let archive = m.mod_specs().find(|s| s.id == "archive-mod").unwrap();
    let asset = archive.package.parts[0].url.rsplit('/').next().unwrap().to_owned();
    let hidden = tmp.path().join("hidden");
    std::fs::rename(release.join(&asset), &hidden).unwrap();

    let user = Instance::new(tmp.path().join("user"));
    let (actions, result) = try_install(&user, &m);
    assert_eq!(
        actions,
        [
            Action::Base,
            Action::Install { id: "cet".into() },
            Action::Install { id: "archive-mod".into() },
            Action::Install { id: "redmod-thing".into() },
        ]
    );
    let err = result.unwrap_err();
    assert!(err.to_string().contains("HTTP 404"), "{err}");
    let st = State::load(&state_path(&user)).unwrap();
    assert!(st.base_hash.is_some());
    assert_eq!(st.mods.keys().collect::<Vec<_>>(), ["cet"], "everything before the failure is installed");
    assert_eq!(st.build_version, None);

    // Half of the missing part arrived in an earlier session.
    let data = std::fs::read(&hidden).unwrap();
    let partial = user
        .root()
        .join(".lyno/cache")
        .join(format!("archive-mod-{}.001.partial", &archive.package.hash[..16]));
    std::fs::write(&partial, &data[..data.len() / 2]).unwrap();
    std::fs::rename(&hidden, release.join(&asset)).unwrap();
    let state = State::load(&state_path(&user)).unwrap();
    let p = plan(&m, &state, &ModList::load(&user.modlist_path("LYNO")).unwrap_or_default());
    assert!(lyno_core::install::cached_bytes(&user, &m, &p) >= (data.len() / 2) as u64);

    requests.lock().unwrap().clear();
    assert_eq!(install(&user, &m), [Action::Install { id: "archive-mod".into() }, Action::Install { id: "redmod-thing".into() }]);
    let log = requests.lock().unwrap().clone();
    assert!(log.iter().all(|r| !r.starts_with("cet-") && !r.starts_with("base-")), "{log:?}");
    assert!(log.contains(&format!("{asset}@{}", data.len() / 2)), "resumed, not restarted: {log:?}");
    assert!(!log.contains(&asset), "{log:?}");
    let st = State::load(&state_path(&user)).unwrap();
    assert_eq!(st.build_version.as_deref(), Some("1.0.0"));
    assert_eq!(
        mod_tree_hash(&user.mods_dir().join("Archive Mod")).unwrap(),
        mod_tree_hash(&author.join("mods/Archive Mod")).unwrap()
    );
}

#[test]
fn build_install_update() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    let user_root = tmp.path().join("user");
    author_instance(&author);
    let (base_url, requests) = serve(release.clone());

    // v1
    let mut no_info = |_: &lyno_core::meta::ModMeta| ModInfo { author: Some("psiberx".into()), title: None };
    let out = tmp.path().join("out");
    let out1 = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    upload(&out1, &release);
    assert!(out1.warnings.is_empty(), "{:?}", out1.warnings);
    let m1 = out1.manifest;
    assert_eq!(m1.mod_specs().count(), 3);
    assert!(m1.redmod, "REDmod mod detected");
    let cet = m1.mod_specs().find(|m| m.id == "cet").unwrap();
    assert!(cet.package.parts.len() > 1, "CET should be split into parts");
    assert_eq!(cet.nexus.as_ref().unwrap().url(), "https://www.nexusmods.com/cyberpunk2077/mods/107");
    assert_eq!(cet.author.as_deref(), Some("psiberx"));
    // Core_separator is `[LYNO] core=true`; the archive mod under it is `optional=true`.
    assert!(!cet.optional);
    assert!(m1.mod_specs().find(|m| m.id == "archive-mod").unwrap().optional);
    assert!(m1.mod_specs().find(|m| m.id == "redmod-thing").unwrap().optional, "outside the core section");

    let user = Instance::new(&user_root);
    let actions = install(&user, &m1);
    assert_eq!(actions.len(), 4, "{actions:?}");

    // Base: MO2 + build profile, but not downloads/overwrite/other profiles.
    assert!(user.is_installed() && user.is_portable());
    assert!(!user_root.join("downloads/cet.zip").exists());
    assert!(!user_root.join("overwrite").exists());
    assert!(!user_root.join("profiles/Private").exists());
    assert!(user_root.join("profiles/LYNO/settings.ini").exists());
    assert!(!user_root.join("profiles/LYNO/UserSettings.json").exists());
    assert!(!user_root.join("profiles/LYNO/saves").exists());
    assert!(user_root.join("plugins/old_plugin.py").exists());
    assert!(!user_root.join("plugins/__pycache__").exists() && !user_root.join(".pnpm-store").exists());
    let ini = std::fs::read_to_string(user.ini_path()).unwrap();
    assert!(ini.contains("gamePath=") && !ini.contains("[Geometry]"), "the author's MO2 window state is not shipped: {ini}");
    for name in ["CET", "Archive Mod"] {
        assert_eq!(mod_tree_hash(&user.mods_dir().join(name)).unwrap(), mod_tree_hash(&author.join("mods").join(name)).unwrap());
    }
    assert!(user.mods_dir().join("Core_separator").is_dir());
    let separator = ModMeta::load(&user.mods_dir().join("Core_separator/meta.ini")).unwrap();
    assert_eq!(separator.color.as_deref(), Some("#0393e1"));
    let managed = |l: ModList| l.entries.into_iter().filter(|e| e.state != EntryState::Unmanaged).collect::<Vec<_>>();
    assert_eq!(
        managed(ModList::load(&user.modlist_path("LYNO")).unwrap()),
        managed(ModList::load(&author.join("profiles/LYNO/modlist.txt")).unwrap())
    );
    user.set_game_path(Path::new(r"C:\Games\Cyberpunk 2077")).unwrap();
    assert!(std::fs::read_to_string(user.ini_path()).unwrap().contains("gamePath=@ByteArray(C:/Games/Cyberpunk 2077)"));

    // The user adds their own mod; updates must keep it.
    write(&user_root, "mods/My Tweak/x.archive", b"mine");
    let mut list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    list.entries.push(lyno_core::modlist::Entry::enabled("My Tweak"));
    list.save(&user.modlist_path("LYNO")).unwrap();

    let st = State::load(&state_path(&user)).unwrap();
    assert_eq!(st.last_update.as_ref().unwrap().from, None, "first install");

    // The player switches the optional mod off in the launcher; core mods can't be.
    let mut list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    set_enabled(&m1, &st, &mut list, "archive-mod", false).unwrap();
    assert!(set_enabled(&m1, &st, &mut list, "cet", false).is_err());
    list.save(&user.modlist_path("LYNO")).unwrap();

    // The user's game already created a mod settings file in overwrite, and
    // the player changed a setting of the archive mod in game.
    write(&user_root, "overwrite/red4ext/plugins/mod_settings/user.ini", b"player default");
    let am_settings = user.mods_dir().join("Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am");
    std::fs::write(am_settings.join("settings.json"), b"player's").unwrap();

    // v2: the archive mod changes; MO2 touched CET's meta.ini on an update
    // check; the game wrote logs and caches; mod settings were moved from
    // overwrite into a settings mod; an MO2 plugin was dropped.
    write(&author, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 3));
    write(&author, "mods/Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am/settings.json", b"author v2");
    write(&author, "mods/Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am/presets.json", b"presets v2");
    write(&author, "mods/Archive Mod/bin/x64/plugins/cyber_engine_tweaks/mods/am/new.ini", b"new setting");
    write(&author, "mods/CET/meta.ini", b"[General]\nmodid=107\nversion=1.35\ngameName=cyberpunk2077\nlastNexusQuery=2026-10-04\n");
    write(&author, "mods/CET/bin/x64/plugins/cyber_engine_tweaks/cyber_engine_tweaks.log", b"log");
    write(&author, "mods/CET/r6/cache/final.redscripts", b"author's bundle");
    write(&author, "mods/LYNO Settings/red4ext/plugins/mod_settings/user.ini", b"build settings");
    write(&author, "mods/LYNO Settings/meta.ini", b"[General]\nmodid=900\n[LYNO]\nid=lyno-settings\n");
    write(&author, "overwrite/bin/x64/plugins/cyber_engine_tweaks/mods/x/settings.json", b"{}");
    std::fs::remove_file(author.join("plugins/old_plugin.py")).unwrap();
    let mut list = ModList::load(&author.join("profiles/LYNO/modlist.txt")).unwrap();
    list.entries.push(lyno_core::modlist::Entry::enabled("LYNO Settings"));
    list.save(&author.join("profiles/LYNO/modlist.txt")).unwrap();

    let out2 = build(&author, &options("1.1.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    upload(&out2, &release);
    // Only this build's assets stay in out/; 1.0.0's live in the older release.
    let staged: std::collections::BTreeSet<_> = std::fs::read_dir(&out)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains(".tar.zst."))
        .collect();
    assert_eq!(staged, out2.assets.iter().map(|a| a.file_name.clone()).collect());
    let new_assets: std::collections::BTreeSet<_> =
        out2.assets.iter().map(|a| a.file_name.split('-').next().unwrap().to_owned()).collect();
    assert_eq!(new_assets, ["archive", "base", "lyno"].map(String::from).into(), "{:?}", out2.assets);
    let repacked: Vec<_> = out2.repacked.iter().map(|r| (r.name.as_str(), r.changed)).collect();
    assert_eq!(repacked, [("base", true), ("Archive Mod", true), ("LYNO Settings", false)]);
    assert_eq!(out2.warnings.len(), 2, "{:?}", out2.warnings);
    assert!(out2.warnings.iter().any(|w| w.contains("\"CET\": 2 generated file(s)")), "{:?}", out2.warnings);
    assert!(out2.warnings.iter().any(|w| w.starts_with("overwrite/ has 1 file(s)")), "{:?}", out2.warnings);
    let m2 = out2.manifest;

    // The player already has the build's new mod, installed by themselves: once in a folder of the build mod's
    // name, once from the same Nexus page under another name. The build's version wins: theirs are kept, switched
    // off, the first renamed to make way. An addon from that page shares no files and stays on.
    write(&user_root, "mods/LYNO Settings/mine.txt", b"mine");
    write(&user_root, "mods/Settings From Nexus/meta.ini", b"[General]\nmodid=900\n");
    write(&user_root, "mods/Settings From Nexus/red4ext/plugins/mod_settings/user.ini", b"older");
    write(&user_root, "mods/Settings Addon/meta.ini", b"[General]\nmodid=900\n");
    write(&user_root, "mods/Settings Addon/r6/tweaks/addon.yaml", b"addon");
    let mut list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    for name in ["LYNO Settings", "Settings From Nexus", "Settings Addon"] {
        list.entries.push(lyno_core::modlist::Entry::enabled(name));
    }
    list.save(&user.modlist_path("LYNO")).unwrap();

    requests.lock().unwrap().clear();
    let actions = install(&user, &m2);
    assert_eq!(
        actions,
        [
            Action::Base,
            Action::Update { id: "archive-mod".into(), from_folder: "Archive Mod".into() },
            Action::Install { id: "lyno-settings".into() },
        ]
    );
    assert!(requests.lock().unwrap().iter().all(|r| !r.starts_with("cet-")));
    assert!(!user_root.join("plugins/old_plugin.py").exists(), "dropped base file removed");
    assert!(user_root.join("ModOrganizer.exe").exists());
    assert_eq!(
        std::fs::read(user_root.join("overwrite/red4ext/plugins/mod_settings/user.ini")).unwrap(),
        b"player default",
        "the player's settings win over the build's new ones"
    );
    assert!(!user_root.join(".lyno/overwrite-backup/1.1.0/red4ext/plugins/mod_settings/user.ini").exists());
    // An update keeps the settings the player changed; the rest, new ones included, come from the build.
    assert_eq!(std::fs::read(am_settings.join("settings.json")).unwrap(), b"player's");
    assert_eq!(std::fs::read(am_settings.join("presets.json")).unwrap(), b"presets v2");
    assert_eq!(std::fs::read(am_settings.join("new.ini")).unwrap(), b"new setting");
    // Back as the build ships it, so the integrity check below sees only CET's binding.
    std::fs::write(am_settings.join("settings.json"), b"author v2").unwrap();
    assert_eq!(
        std::fs::read(user.mods_dir().join("Archive Mod/archive/pc/mod/a.archive")).unwrap(),
        std::fs::read(author.join("mods/Archive Mod/archive/pc/mod/a.archive")).unwrap()
    );
    assert!(user_root.join("mods/My Tweak/x.archive").exists());
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    let tail: Vec<_> = list.entries.iter().rev().take(6).rev().map(|e| (e.name.as_str(), e.state)).collect();
    assert_eq!(
        tail,
        [
            ("LYNO Settings", EntryState::Enabled),
            ("LYNO USER MODS_separator", EntryState::Disabled),
            ("My Tweak", EntryState::Enabled),
            ("LYNO Settings (ваш)", EntryState::Disabled),
            ("Settings From Nexus", EntryState::Disabled),
            ("Settings Addon", EntryState::Enabled),
        ],
        "the player's mods go over the build, in their section; their copies of the build's new mod are off"
    );
    assert_eq!(std::fs::read(user_root.join("mods/LYNO Settings (ваш)/mine.txt")).unwrap(), b"mine");
    assert_eq!(std::fs::read(user_root.join("mods/LYNO Settings/red4ext/plugins/mod_settings/user.ini")).unwrap(), b"build settings");
    assert_eq!(list.get("Archive Mod").unwrap().state, EntryState::Disabled, "player's choice survives the update");
    assert_eq!(list.get("CET").unwrap().state, EntryState::Enabled);
    let st = State::load(&state_path(&user)).unwrap();
    assert_eq!(st.build_version.as_deref(), Some("1.1.0"));
    let record = st.last_update.unwrap();
    assert_eq!(record.from.as_deref(), Some("1.0.0"));
    assert_eq!(record.added, ["lyno-settings"]);
    assert_eq!(record.updated, ["archive-mod"]);
    let copies: Vec<_> = record.own_copies.iter().map(|c| (c.id.as_str(), c.folder.as_str(), c.renamed_from.as_deref())).collect();
    assert_eq!(copies, [("lyno-settings", "LYNO Settings (ваш)", Some("LYNO Settings")), ("lyno-settings", "Settings From Nexus", None)]);
    assert!(!user_root.join(".lyno/cache").exists());

    // Integrity check: a fresh install is intact even after MO2 and the game
    // touched it. The player rebinds CET (a setting, not damage); antivirus eats
    // CET's .asi and MO2's exe. Repair downloads only those again, keeps the
    // binding and doesn't count as an update; a repair with reset brings back
    // the build's binding.
    let check_integrity = || verify(&user, games::cyberpunk(), &State::load(&state_path(&user)).unwrap(), &AtomicBool::new(false), &mut |_| {}).unwrap();
    let repair = |ids: &[&str], base: bool, reset: bool| {
        let mut st = State::load(&state_path(&user)).unwrap();
        mark(&mut st, &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>(), base, reset);
        st.save(&state_path(&user)).unwrap();
        install(&user, &m2)
    };
    let report = check_integrity();
    assert!(report.customized.iter().any(|c| c.id == "lyno-settings" && c.files.sample == ["overwrite/red4ext/plugins/mod_settings/user.ini"]));
    assert_eq!(repair(&["lyno-settings"], false, true), [Action::Repair { id: "lyno-settings".into(), from_folder: "LYNO Settings".into() }]);
    assert!(!user_root.join("overwrite/red4ext/plugins/mod_settings/user.ini").exists());
    assert_eq!(std::fs::read(user_root.join(".lyno/overwrite-backup/1.1.0/red4ext/plugins/mod_settings/user.ini")).unwrap(), b"player default");
    let bindings = user_root.join("mods/CET/bin/x64/plugins/cyber_engine_tweaks/bindings.json");
    write(&user_root, "mods/CET/meta.ini", b"[General]\nlastNexusQuery=2026-10-05\n");
    write(&user_root, "mods/CET/bin/x64/plugins/cyber_engine_tweaks/cyber_engine_tweaks.log", b"log");
    let report = check_integrity();
    assert_eq!((report.damaged.len(), report.customized.len()), (0, 0), "{report:?}");
    std::fs::write(&bindings, b"{\"overlay\": \"F2\"}").unwrap();
    std::fs::remove_file(user_root.join("mods/CET/bin/x64/plugins/cyber_engine_tweaks.asi")).unwrap();
    std::fs::remove_file(user_root.join("ModOrganizer.exe")).unwrap();
    let report = check_integrity();
    assert_eq!(report.checked, 4);
    assert_eq!(report.damaged.len(), 2, "{report:?}");
    let Problem::Files { missing, .. } = &report.damaged[0].problem else { panic!("{report:?}") };
    assert_eq!(missing.sample, ["ModOrganizer.exe"]);
    let Problem::Files { missing, changed, added } = &report.damaged[1].problem else { panic!("{report:?}") };
    assert_eq!(report.damaged[1].id.as_deref(), Some("cet"));
    assert_eq!((missing.sample.as_slice(), changed.count, added.count), (&["bin/x64/plugins/cyber_engine_tweaks.asi".to_string()][..], 0, 0));
    assert_eq!(report.customized[0].files.sample, ["bin/x64/plugins/cyber_engine_tweaks/bindings.json"]);

    requests.lock().unwrap().clear();
    // The player switches their copy back on: a later repair (same build) leaves it so.
    let mut list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    list.entries.iter_mut().find(|e| e.name == "Settings From Nexus").unwrap().state = EntryState::Enabled;
    list.save(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(repair(&["cet"], true, false), [Action::Base, Action::Repair { id: "cet".into(), from_folder: "CET".into() }]);
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(list.get("Settings From Nexus").unwrap().state, EntryState::Enabled, "their choice after the update stays");
    assert!(requests.lock().unwrap().iter().all(|r| r.starts_with("cet-") || r.starts_with("base-")), "{requests:?}");
    let report = check_integrity();
    assert_eq!(report.damaged, []);
    assert_eq!(report.customized.len(), 1, "the binding is still the player's");
    assert_eq!(std::fs::read(&bindings).unwrap(), b"{\"overlay\": \"F2\"}");
    assert!(user_root.join("ModOrganizer.exe").exists());
    let st = State::load(&state_path(&user)).unwrap();
    assert!(!st.base_damaged && !st.mods["cet"].damaged);
    assert_eq!(st.last_update.as_ref().unwrap().updated, ["archive-mod"], "repair is not an update");
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(list.get("Archive Mod").unwrap().state, EntryState::Disabled, "player's choice survives a repair");
    assert!(user_root.join("mods/My Tweak/x.archive").exists());

    assert_eq!(repair(&["cet"], false, true), [Action::Repair { id: "cet".into(), from_folder: "CET".into() }]);
    assert_eq!(std::fs::read(&bindings).unwrap(), b"{\"overlay\": \"F1\"}");
    let report = check_integrity();
    assert_eq!((report.damaged.len(), report.customized.len()), (0, 0), "{report:?}");
    assert!(!State::load(&state_path(&user)).unwrap().mods["cet"].reset_settings);

    // Before publishing: every part, including ones reused from 1.0.0, is
    // reachable with the right size; a missing or truncated asset is caught.
    let check = |m: &Manifest| check_published(m, &Downloader::new(), &|_, _| {});
    assert_eq!(check(&m2), Vec::<String>::new());
    let cet_part = &m2.mod_specs().find(|m| m.id == "cet").unwrap().package.parts[0];
    let file = |url: &str| release.join(url.rsplit('/').next().unwrap());
    std::fs::write(file(&cet_part.url), b"short").unwrap();
    std::fs::remove_file(file(&m2.base.parts[0].url)).unwrap();
    let errors = check(&m2);
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().any(|e| e.contains("HTTP 404")), "{errors:?}");
    assert!(errors.iter().any(|e| e.contains("5 bytes, expected")), "{errors:?}");

    // A run interrupted after some packages were written: the rerun picks them
    // up instead of packing again, and drops whatever else is in out/.
    let out3 = tmp.path().join("out3");
    let first = build(&author, &options("2.0.0", &base_url, &out3, None), &mut no_info, &mut |_| {}).unwrap();
    std::fs::remove_file(out3.join("manifest.json")).ok();
    write(&out3, "old-0123456789abcdef.tar.zst.001", b"stale part");
    write(&out3, "cet.packing.tar.zst.001", b"half-written part");
    let mut logs = Vec::new();
    let again = build(&author, &options("2.0.0", &base_url, &out3, None), &mut no_info, &mut |m| logs.push(m.to_owned())).unwrap();
    assert!(logs.iter().all(|l| !l.contains("packing") && !l.contains("hashing")), "{logs:?}");
    assert!(logs.iter().any(|l| l.contains("already packed")), "{logs:?}");
    assert_eq!(again.manifest, first.manifest);
    let names = |o: &lyno_core::publish::BuildOutput| o.assets.iter().map(|a| a.file_name.clone()).collect::<Vec<_>>();
    assert_eq!(names(&again), names(&first));
    assert!(!out3.join("old-0123456789abcdef.tar.zst.001").exists());
    assert!(!out3.join("cet.packing.tar.zst.001").exists());

    // Next release with nothing changed: every hash comes from the cache.
    let mut logs = Vec::new();
    let next = build(&author, &options("2.0.1", &base_url, &out3, Some(again.manifest)), &mut no_info, &mut |m| {
        logs.push(m.to_owned())
    })
    .unwrap();
    assert!(next.assets.is_empty(), "{:?}", next.assets);
    assert!(logs.is_empty(), "nothing read or packed: {logs:?}");
    assert!(std::fs::read_dir(&out3).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().contains(".tar.zst.")));
}

/// Stands in for GitHub: releases are folders under the served directory, the
/// beta and release manifests are strings. `lose` names an asset whose upload
/// "succeeds" without the file arriving.
struct FakeHost {
    releases: PathBuf,
    published: Option<String>,
    released: Option<String>,
    uploads: Vec<String>,
    lose: Option<String>,
}

impl Host for FakeHost {
    fn published_manifest(&mut self, channel: Channel) -> lyno_core::Result<Option<String>> {
        Ok(match channel {
            Channel::Beta => self.published.clone(),
            Channel::Release => self.released.clone(),
        })
    }

    fn release_assets(&mut self, tag: &str) -> lyno_core::Result<Option<std::collections::HashMap<String, u64>>> {
        let Ok(entries) = std::fs::read_dir(self.releases.join(tag)) else { return Ok(None) };
        Ok(Some(entries.map(|e| e.unwrap()).map(|e| (e.file_name().to_string_lossy().into_owned(), e.metadata().unwrap().len())).collect()))
    }

    fn create_release(&mut self, tag: &str, _title: &str, _notes: &str) -> lyno_core::Result<()> {
        std::fs::create_dir_all(self.releases.join(tag)).unwrap();
        Ok(())
    }

    fn upload_asset(&mut self, tag: &str, path: &Path, _progress: &dyn Fn(u64)) -> lyno_core::Result<()> {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        self.uploads.push(name.clone());
        if self.lose.as_ref() != Some(&name) {
            std::fs::copy(path, self.releases.join(tag).join(&name)).unwrap();
        }
        Ok(())
    }

    fn push_manifest(&mut self, channel: Channel, _version: &str, path: &Path) -> lyno_core::Result<()> {
        let text = Some(std::fs::read_to_string(path).unwrap());
        match channel {
            Channel::Beta => self.published = text,
            Channel::Release => self.released = text,
        }
        Ok(())
    }
}

/// The author plays in their own launcher instance: mods under `LYNO USER
/// MODS` are theirs and stay out of the build. Publishing uploads what is
/// missing and makes the manifest live only once every part downloads and the
/// author confirms; a re-run after a failure uploads only what is still missing.
#[test]
fn personal_mods_stay_out_and_publish_goes_live_last() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let releases = tmp.path().join("releases");
    let out = tmp.path().join("out");
    author_instance(&author);
    std::fs::create_dir_all(author.join("mods/LYNO USER MODS_separator")).unwrap();
    write(&author, "mods/My Test/archive/pc/mod/test.archive", b"experiment");
    let mut list = ModList::load(&author.join("profiles/LYNO/modlist.txt")).unwrap();
    list.entries.push(lyno_core::modlist::Entry::separator("LYNO USER MODS"));
    list.entries.push(lyno_core::modlist::Entry::enabled("My Test"));
    list.save(&author.join("profiles/LYNO/modlist.txt")).unwrap();

    let (root, _) = serve(releases.clone());
    let base_url = format!("{root}/{}", release_tag("1.0.0"));
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    assert_eq!(built.manifest.mod_specs().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["CET", "Archive Mod", "REDmod Thing"]);
    let titles: Vec<_> = built
        .manifest
        .mods
        .iter()
        .filter_map(|e| match e {
            lyno_core::manifest::ModEntry::Separator { title, .. } => Some(title.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(titles, ["Core", "Extras"]);
    assert_eq!(built.warnings, ["1 mod(s) under LYNO USER MODS are not shipped: My Test"]);
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built.manifest).unwrap()).unwrap();

    let lost = built.assets[0].file_name.clone();
    let mut host = FakeHost { releases: releases.clone(), published: None, released: None, uploads: vec![], lose: Some(lost.clone()) };
    let opts = PublishOptions { out: &out, download_root: &root };
    let no = AtomicBool::new(false);
    let run = |host: &mut FakeHost, answer: bool| publish(host, &opts, &Downloader::new(), &no, &mut |_| answer, &|_| {});

    let err = run(&mut host, true).unwrap_err().to_string();
    assert!(err.starts_with("1 part(s) are not downloadable") && err.contains(&lost), "{err}");
    assert_eq!(host.published, None, "nothing goes live while a part is missing");
    assert_eq!(host.uploads.len(), built.assets.len());

    host.lose = None;
    host.uploads.clear();
    assert!(matches!(run(&mut host, false), Err(lyno_core::Error::Cancelled)));
    assert_eq!(host.uploads, [lost], "only the missing asset is uploaded again");
    assert_eq!(host.published, None, "not confirmed");

    host.uploads.clear();
    let live = run(&mut host, true).unwrap();
    assert_eq!(live.build_version, "1.0.0");
    assert!(host.uploads.is_empty());
    assert_eq!(Manifest::from_json(host.published.as_ref().unwrap()).unwrap(), built.manifest);

    let err = run(&mut host, true).unwrap_err().to_string();
    assert_eq!(err, "build 1.0.0 is already in beta");

    // Beta reaches everyone by copying the manifest: nothing is uploaded, and only once.
    assert_eq!(host.released, None, "beta is not release");
    host.uploads.clear();
    let released = promote(&mut host, &Downloader::new(), &|_| {}).unwrap();
    assert_eq!(released, built.manifest);
    assert_eq!(host.released, host.published);
    assert!(host.uploads.is_empty());
    let err = promote(&mut host, &Downloader::new(), &|_| {}).unwrap_err().to_string();
    assert_eq!(err, "build 1.0.0 is already released");
    host.published = None;
    host.released = None;
    let err = promote(&mut host, &Downloader::new(), &|_| {}).unwrap_err().to_string();
    assert_eq!(err, "nothing is published to beta yet");
}

#[test]
fn publishes_with_reused_parts_from_renamed_repository() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let old_releases = tmp.path().join("old_releases");
    let new_releases = tmp.path().join("new_releases");
    let out = tmp.path().join("out");
    author_instance(&author);

    let (old_root, _) = serve(old_releases.clone());
    let (new_root, _) = serve(new_releases.clone());
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let no = AtomicBool::new(false);

    let built1 = build(&author, &options("1.0.0", &format!("{old_root}/{}", release_tag("1.0.0")), &out, None), &mut no_info, &mut |_| {}).unwrap();
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built1.manifest).unwrap()).unwrap();
    let mut old_host = FakeHost { releases: old_releases, published: None, released: None, uploads: vec![], lose: None };
    let old_opts = PublishOptions { out: &out, download_root: &old_root };
    let m1 = publish(&mut old_host, &old_opts, &Downloader::new(), &no, &mut |_| true, &|_| {}).unwrap();

    write(&author, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 9));
    let built_wrong = build(&author, &options("1.1.0", &format!("{old_root}/{}", release_tag("1.1.0")), &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built_wrong.manifest).unwrap()).unwrap();
    let mut new_host = FakeHost { releases: new_releases, published: None, released: None, uploads: vec![], lose: None };
    let new_opts = PublishOptions { out: &out, download_root: &new_root };
    let err = publish(&mut new_host, &new_opts, &Downloader::new(), &no, &mut |_| true, &|_| {}).unwrap_err().to_string();
    assert!(err.contains("not a release asset under"), "{err}");
    assert!(new_host.uploads.is_empty());

    let built2 = build(&author, &options("1.1.0", &format!("{new_root}/{}", release_tag("1.1.0")), &out, Some(m1)), &mut no_info, &mut |_| {}).unwrap();
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built2.manifest).unwrap()).unwrap();
    let live = publish(&mut new_host, &new_opts, &Downloader::new(), &no, &mut |_| true, &|_| {}).unwrap();
    assert_eq!(live.build_version, "1.1.0");
    assert!(!new_host.uploads.is_empty());
    assert!(new_host.uploads.iter().all(|u| u.starts_with("archive-mod-")), "{:?}", new_host.uploads);
    assert!(live.base.parts[0].url.starts_with(&old_root), "{}", live.base.parts[0].url);
    let archive_mod = live.mod_specs().find(|m| m.id == "archive-mod").unwrap();
    assert!(archive_mod.package.parts[0].url.starts_with(&new_root), "{}", archive_mod.package.parts[0].url);
    promote(&mut new_host, &Downloader::new(), &|_| {}).unwrap();

    let built3 = build(&author, &options("1.1.1", &format!("{new_root}/{}", release_tag("1.1.1")), &out, Some(live)), &mut no_info, &mut |_| {}).unwrap();
    assert!(built3.assets.is_empty(), "{:?}", built3.assets);
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built3.manifest).unwrap()).unwrap();
    new_host.uploads.clear();
    let live3 = publish(&mut new_host, &new_opts, &Downloader::new(), &no, &mut |_| true, &|_| {}).unwrap();
    assert_eq!(live3.build_version, "1.1.1");
    assert!(new_host.uploads.is_empty());
}

#[test]
fn publish_uploads_and_checks_setup_images_and_fomod_configs() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let releases = tmp.path().join("releases");
    let out = tmp.path().join("out");
    author_instance(&author);
    write(&author, "downloads/HUD-1-1.zip", &hud_zip());
    write(&author, "mods/HUD/meta.ini", format!("[General]\nmodid=9\ninstallationFile=HUD-1-1.zip\n[LYNO]\nfomod={}\n", hud_choice("Red")).as_bytes());
    write(&author, "mods/HUD/r6/scripts/hud.reds", b"hud core");
    write(&author, "mods/HUD/archive/pc/mod/hud.archive", b"red hud");
    let list = std::fs::read_to_string(author.join("profiles/LYNO/modlist.txt")).unwrap();
    write(&author, "profiles/LYNO/modlist.txt", list.replace("+REDmod Thing", "+HUD\r\n+REDmod Thing").as_bytes());

    let picture = wizard::save_image(&author, b"JPEG wizard preview").unwrap();
    let question = Question {
        id: "extras".into(),
        title: "Extras".into(),
        description: String::new(),
        pick: Pick::One,
        choices: vec![
            choice("archive", &["archive-mod"], Some(picture.clone())),
            choice("redmod", &["redmod-thing"], None),
        ],
    };
    let draft = Setup {
        pages: vec![Page {
            title: "Setup".into(),
            description: String::new(),
            items: vec![Item::Question(question), Item::Fomod { mod_id: "hud".into() }],
        }],
        ..Default::default()
    };
    wizard::save_draft(&author, &draft).unwrap();

    let (root, _) = serve(releases.clone());
    let base_url = format!("{root}/{}", release_tag("1.0.0"));
    let built = build(&author, &options("1.0.0", &base_url, &out, None), &mut |_| ModInfo::default(), &mut |_| {}).unwrap();
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built.manifest).unwrap()).unwrap();

    let mut host = FakeHost { releases: releases.clone(), published: None, released: None, uploads: vec![], lose: None };
    let opts = PublishOptions { out: &out, download_root: &root };
    let no = AtomicBool::new(false);
    let live = publish(&mut host, &opts, &Downloader::new(), &no, &mut |_| true, &|_| {}).unwrap();

    let setup_asset = live.setup.as_ref().unwrap().images.as_ref().unwrap().parts[0].url.rsplit('/').next().unwrap().to_owned();
    let fomod_asset = live.mod_specs().find(|m| m.id == "hud").unwrap().fomod.as_ref().unwrap().config.parts[0].url.rsplit('/').next().unwrap().to_owned();
    assert!(host.uploads.contains(&setup_asset), "{:?}", host.uploads);
    assert!(host.uploads.contains(&fomod_asset), "{:?}", host.uploads);

    let user = Instance::new(tmp.path().join("user"));
    let images = wizard::images(&user, &Downloader::new(), live.setup.as_ref().unwrap()).unwrap();
    assert!(images[&picture].starts_with("data:image/jpeg;base64,"));
    let hud = live.mod_specs().find(|m| m.id == "hud").unwrap();
    let (_, fomod_images) = wizard::fomod_config(&user, &Downloader::new(), hud).unwrap();
    assert_eq!(fomod_images["fomod/red.png"], "data:image/png;base64,UE5H");

    std::fs::remove_file(releases.join(release_tag("1.0.0")).join(&setup_asset)).unwrap();
    std::fs::remove_file(releases.join(release_tag("1.0.0")).join(&fomod_asset)).unwrap();
    let errors = check_published(&live, &Downloader::new(), &|_, _| {});
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().any(|e| e.contains(&setup_asset)), "{errors:?}");
    assert!(errors.iter().any(|e| e.contains(&fomod_asset)), "{errors:?}");
    let err = promote(&mut host, &Downloader::new(), &|_| {}).unwrap_err().to_string();
    assert!(err.starts_with("2 part(s) are not downloadable"), "{err}");
}

/// The author installs the build with the launcher like a player, keeps
/// playing and editing mods there, and releases from that instance. Their
/// changes show up as pending, not as damage; the release reuses every package
/// they didn't touch; afterwards the instance is the installed build again,
/// with nothing to download.
#[test]
fn author_releases_from_launcher_instance() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    let out = tmp.path().join("out");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let mut nexus = |_: &ModMeta| ModInfo { author: Some("psiberx".into()), title: None };
    let out1 = build(&author, &options("1.0.0", &base_url, &out, None), &mut nexus, &mut |_| {}).unwrap();
    upload(&out1, &release);
    let m1 = out1.manifest;

    let inst = Instance::new(tmp.path().join("launcher"));
    install(&inst, &m1);
    let check = || verify(&inst, games::cyberpunk(), &State::load(&state_path(&inst)).unwrap(), &AtomicBool::new(false), &mut |_| {}).unwrap();
    assert_eq!(pending(&inst, &m1).unwrap(), Pending::default());
    assert_eq!(check().damaged, []);

    // Edit a mod, add one to the build, switch one off, try one privately.
    write(inst.root(), "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 9));
    write(inst.root(), "mods/New Mod/archive/pc/mod/new.archive", b"new");
    write(inst.root(), "mods/My Test/archive/pc/mod/test.archive", b"experiment");
    std::fs::create_dir_all(inst.mods_dir().join("LYNO USER MODS_separator")).unwrap();
    let path = inst.modlist_path("LYNO");
    let mut list = ModList::load(&path).unwrap();
    list.entries.iter_mut().find(|e| e.name == "REDmod Thing").unwrap().state = EntryState::Disabled;
    list.entries.push(lyno_core::modlist::Entry::enabled("New Mod"));
    list.entries.push(lyno_core::modlist::Entry::separator("LYNO USER MODS"));
    list.entries.push(lyno_core::modlist::Entry::enabled("My Test"));
    list.save(&path).unwrap();

    let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(
        pending(&inst, &m1).unwrap(),
        Pending { added: names(&["New Mod"]), toggled: names(&["REDmod Thing"]), personal: names(&["My Test"]), ..Default::default() }
    );
    let report = check();
    assert_eq!(report.damaged.iter().map(|d| d.id.as_deref()).collect::<Vec<_>>(), [Some("archive-mod")], "{report:?}");

    // Running MO2 rewrites its window state and Python its bytecode: not a base change.
    let ini = std::fs::read_to_string(inst.ini_path()).unwrap();
    write(inst.root(), "ModOrganizer.ini", format!("{ini}\r\n[Widgets]\r\nMainWindow_modList_index=Core\r\n[Servers]\r\n1\\lastSeen=2026-10-05\r\n").as_bytes());
    write(inst.root(), "plugins/__pycache__/x.cpython-312.pyc", b"bytecode");

    // No Nexus key in the launcher: authors stay as published.
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let mut cancelled = options("1.1.0", &base_url, &out, Some(m1.clone()));
    cancelled.cancel = Some(std::sync::Arc::new(AtomicBool::new(true)));
    assert!(matches!(build(inst.root(), &cancelled, &mut no_info, &mut |_| {}), Err(lyno_core::Error::Cancelled)));
    let out2 = build(inst.root(), &options("1.1.0", &base_url, &out, Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    assert_eq!(out2.manifest.mod_specs().find(|m| m.id == "cet").unwrap().author.as_deref(), Some("psiberx"));
    let repacked: Vec<_> = out2.repacked.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(repacked, ["Archive Mod", "New Mod"], "base, CET and the switched mod are reused");
    let sizes: u64 = out2.repacked.iter().map(|r| out2.upload_size(&r.name)).sum();
    assert_eq!(sizes, out2.assets.iter().map(|a| a.size).sum::<u64>(), "every new part belongs to a repacked package");
    assert!(out2.upload_size("New Mod") > 0);
    upload(&out2, &release);
    let m2 = out2.manifest;
    assert!(!m2.mod_specs().any(|m| m.name == "My Test"));
    assert!(!m2.mod_specs().find(|m| m.name == "REDmod Thing").unwrap().enabled);

    let st = adopt(&inst, games::cyberpunk(), &m2, Some(&out)).unwrap();
    assert_eq!(st.build_version.as_deref(), Some("1.1.0"));
    let record = st.last_update.as_ref().unwrap();
    assert_eq!((record.added.as_slice(), record.updated.as_slice()), (&["new-mod".to_string()][..], &["archive-mod".to_string()][..]));
    let p = plan(&m2, &st, &ModList::load(&path).unwrap());
    assert!(p.is_up_to_date(), "{:?}", p.actions);
    assert_eq!(pending(&inst, &m2).unwrap(), Pending { personal: vec!["My Test".into()], ..Default::default() });
    assert_eq!(check().damaged, []);
    assert!(inst.root().join("mods/My Test/archive/pc/mod/test.archive").exists());

    // A separator recolored, another renamed (in MO2 or the launcher: its folder and list entry): changes of the build,
    // not of its order.
    lyno_core::meta::save_color(&inst.mods_dir().join("Core_separator/meta.ini"), Some("#ff3b5c")).unwrap();
    lyno_core::mod_install::rename(&inst, "Extras_separator", "10 - Extras - Optional_separator").unwrap();
    let p = pending(&inst, &m2).unwrap();
    assert_eq!(p.separators, ["Core", "10 - Extras - Optional"], "{p:?}");
    assert!(!p.reordered && !p.is_empty(), "{p:?}");
    lyno_core::meta::save_color(&inst.mods_dir().join("Core_separator/meta.ini"), Some("#0393e1")).unwrap();
    lyno_core::mod_install::rename(&inst, "10 - Extras - Optional_separator", "Extras_separator").unwrap();
    assert_eq!(pending(&inst, &m2).unwrap(), Pending { personal: vec!["My Test".into()], ..Default::default() });

    // Rename (kept by `[LYNO] id=`), reorder and drop a mod.
    write(inst.root(), "mods/New Mod/meta.ini", b"[LYNO]\nid=new-mod\n");
    std::fs::rename(inst.mods_dir().join("New Mod"), inst.mods_dir().join("Newer Mod")).unwrap();
    let mut list = ModList::load(&path).unwrap();
    list.entries.iter_mut().find(|e| e.name == "New Mod").unwrap().name = "Newer Mod".into();
    list.entries.retain(|e| e.name != "REDmod Thing");
    let cet = list.entries.iter().position(|e| e.name == "CET").unwrap();
    list.entries.swap(cet, cet + 1);
    list.save(&path).unwrap();
    let p = pending(&inst, &m2).unwrap();
    assert_eq!(p.renamed, [("New Mod".to_string(), "Newer Mod".to_string())]);
    assert_eq!(p.removed, ["REDmod Thing"]);
    assert!(p.reordered && p.added.is_empty() && p.toggled.is_empty(), "{p:?}");

    // The author takes back edits of a mod: its published package comes again from the
    // release, the list stays as they made it.
    let installer = Installer { inst: &inst, game: games::cyberpunk(), manifest: &m2, downloader: &Downloader::new(), cancel: &AtomicBool::new(false) };
    let am = inst.mods_dir().join("Archive Mod");
    let am_settings = am.join("bin/x64/plugins/cyber_engine_tweaks/mods/am/settings.json");
    write(&am, "archive/pc/mod/a.archive", &noise(200_000, 11));
    write(&am, "archive/pc/mod/extra.archive", b"try");
    std::fs::write(&am_settings, b"author v2").unwrap();
    let list_before = std::fs::read(&path).unwrap();
    let mut events = Vec::new();
    installer.rollback("archive-mod", "Archive Mod", true, &mut |e| events.push(e)).unwrap();
    assert!(matches!(events.last(), Some(Event::Done)), "{events:?}");
    assert!(!am.join("archive/pc/mod/extra.archive").exists());
    assert_eq!(std::fs::read(&am_settings).unwrap(), b"author v2", "settings kept on request");
    // "New Mod" was renamed above, outside the launcher: its recorded folder is gone.
    let report = check();
    assert_eq!(report.damaged.iter().map(|d| d.folder.as_str()).collect::<Vec<_>>(), ["New Mod"], "{report:?}");
    assert_eq!(report.customized.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["archive-mod"]);
    installer.rollback("archive-mod", "Archive Mod", false, &mut |_| {}).unwrap();
    assert_eq!(std::fs::read(&am_settings).unwrap(), b"author v1");
    assert_eq!(std::fs::read(&path).unwrap(), list_before, "the list is the author's");

    // A renamed mod keeps its new folder and stays the same mod.
    write(&inst.mods_dir().join("Newer Mod"), "archive/pc/mod/new.archive", b"edited");
    installer.rollback("new-mod", "Newer Mod", false, &mut |_| {}).unwrap();
    assert_eq!(std::fs::read(inst.root().join("mods/Newer Mod/archive/pc/mod/new.archive")).unwrap(), b"new");
    assert_eq!(pending(&inst, &m2).unwrap().renamed, [("New Mod".to_string(), "Newer Mod".to_string())]);
    assert_eq!(check().damaged, [], "the rolled back folder is recorded under its new name");
    assert!(installer.rollback("new-mod", "CET", false, &mut |_| {}).is_err(), "another mod's folder");
    assert!(std::fs::read(inst.root().join("mods/CET/bin/x64/plugins/cyber_engine_tweaks.asi")).is_ok());

    // A build from another instance is not adopted.
    let other = Instance::new(tmp.path().join("other"));
    install(&other, &m1);
    assert!(adopt(&other, games::cyberpunk(), &m2, None).unwrap_err().to_string().contains("\"New Mod\""));
}

/// What a fake GitHub holds: the manifests on `main` and releases with assets.
#[derive(Default)]
struct FakeGitHub {
    /// Repository path (`build/manifest.json`, `build/manifest-beta.json`) → (blob sha, content)
    manifests: std::collections::HashMap<String, (String, Vec<u8>)>,
    /// Commits of both manifests, oldest first: (commit sha, message, content, file).
    history: Vec<(String, String, Vec<u8>, String)>,
    /// (id, tag)
    releases: Vec<(u64, String)>,
    /// asset id → (release id, name, bytes)
    assets: std::collections::BTreeMap<u64, (u64, String, Vec<u8>)>,
    next_id: u64,
    /// "METHOD path" of every API call.
    log: Vec<String>,
}

/// GitHub's REST API as far as [`lyno_core::github::GitHub`] uses it, plus
/// release downloads under `/download/<tag>/<name>`. Uploads must carry a
/// Content-Length, as on uploads.github.com.
fn fake_github(token: &'static str) -> (String, std::sync::Arc<std::sync::Mutex<FakeGitHub>>) {
    use base64::Engine;
    use std::io::Read;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let state = std::sync::Arc::new(std::sync::Mutex::new(FakeGitHub { next_id: 1, ..Default::default() }));
    let shared = state.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            let mut headers = std::collections::HashMap::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some((k, v)) = line.split_once(':') {
                    headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_owned());
                }
            }
            let mut words = request.split_whitespace();
            let (method, target) = (words.next().unwrap().to_owned(), words.next().unwrap().to_owned());
            let (path, query) = target.split_once('?').unwrap_or((&target, ""));
            let mut body = Vec::new();
            if headers.contains_key("transfer-encoding") {
                write!(stream, "HTTP/1.1 411 Length Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                continue;
            }
            if let Some(len) = headers.get("content-length") {
                body.resize(len.parse().unwrap(), 0);
                reader.read_exact(&mut body).unwrap();
            }
            let json = |v: serde_json::Value| v.to_string().into_bytes();
            let mut st = shared.lock().unwrap();
            let (status, out): (u16, Vec<u8>) = if let Some(rest) = path.strip_prefix("/download/") {
                let (tag, name) = rest.split_once('/').unwrap();
                let rid = st.releases.iter().find(|r| r.1 == tag).map(|r| r.0);
                match st.assets.values().find(|a| Some(a.0) == rid && a.1 == name) {
                    Some(a) => (200, a.2.clone()),
                    None => (404, vec![]),
                }
            } else if headers.get("authorization").map(String::as_str) != Some(&format!("Bearer {token}")) {
                (401, json(serde_json::json!({ "message": "Bad credentials" })))
            } else {
                st.log.push(format!("{method} {path}"));
                let id_after = |prefix: &str| path.strip_prefix(prefix).and_then(|r| r.split('/').next()).and_then(|r| r.parse::<u64>().ok());
                match (method.as_str(), path) {
                    ("GET", "/repos/o/r") => (200, json(serde_json::json!({ "permissions": { "push": true } }))),
                    ("GET", "/repos/o/r/commits") => {
                        assert!(query.contains("sha=main"), "{query}");
                        let file = if query.contains("path=build%2Fmanifest-beta.json") { "build/manifest-beta.json" } else { "build/manifest.json" };
                        let list: Vec<_> = st
                            .history
                            .iter()
                            .enumerate()
                            .rev()
                            .filter(|(_, c)| c.3 == file)
                            .map(|(i, (sha, message, ..))| serde_json::json!({ "sha": sha, "commit": { "message": message, "committer": { "date": format!("2026-01-01T00:00:{i:02}Z") } } }))
                            .collect();
                        (200, json(serde_json::json!(list)))
                    }
                    ("GET", p) if p.starts_with("/repos/o/r/contents/build/manifest") && query.starts_with("ref=") && !query.contains("ref=main") => {
                        let commit = query.strip_prefix("ref=").unwrap();
                        match st.history.iter().find(|c| c.0 == commit && p.ends_with(&c.3)) {
                            Some((_, _, content, _)) if headers.get("accept").is_some_and(|a| a.contains("raw")) => (200, content.clone()),
                            Some(_) => (200, json(serde_json::json!({ "sha": "blob" }))),
                            None => (404, json(serde_json::json!({ "message": "No commit found for the ref" }))),
                        }
                    }
                    ("GET", p) if p.starts_with("/repos/o/r/contents/build/manifest") => match st.manifests.get(&p["/repos/o/r/contents/".len()..]) {
                        None => (404, json(serde_json::json!({ "message": "Not Found" }))),
                        Some((_, content)) if headers.get("accept").is_some_and(|a| a.contains("raw")) => (200, content.clone()),
                        Some((sha, _)) => (200, json(serde_json::json!({ "sha": sha }))),
                    },
                    ("PUT", p) if p.starts_with("/repos/o/r/contents/build/manifest") => {
                        let file = p["/repos/o/r/contents/".len()..].to_owned();
                        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
                        match (st.manifests.get(&file), v["sha"].as_str()) {
                            (Some((sha, _)), Some(given)) if sha != given => (409, json(serde_json::json!({ "message": "is at x but expected y" }))),
                            (Some(_), None) => (422, json(serde_json::json!({ "message": "\"sha\" wasn't supplied." }))),
                            _ => {
                                let content = base64::engine::general_purpose::STANDARD.decode(v["content"].as_str().unwrap()).unwrap();
                                let commit = format!("c{}", st.history.len() + 1);
                                st.history.push((commit, v["message"].as_str().unwrap().to_owned(), content.clone(), file.clone()));
                                st.manifests.insert(file, (blake3::hash(&content).to_hex()[..12].to_owned(), content));
                                (200, json(serde_json::json!({})))
                            }
                        }
                    }
                    ("GET", p) if p.starts_with("/repos/o/r/releases/tags/") => {
                        let tag = p.rsplit('/').next().unwrap();
                        match st.releases.iter().find(|r| r.1 == tag) {
                            Some((id, _)) => (200, json(serde_json::json!({ "id": id }))),
                            None => (404, json(serde_json::json!({ "message": "Not Found" }))),
                        }
                    }
                    ("GET", p) if p.ends_with("/assets") => {
                        let rid = id_after("/repos/o/r/releases/").unwrap();
                        let list: Vec<_> = st
                            .assets
                            .iter()
                            .filter(|(_, a)| a.0 == rid)
                            .map(|(id, a)| serde_json::json!({ "id": id, "name": a.1, "size": a.2.len(), "state": "uploaded" }))
                            .collect();
                        (200, json(serde_json::json!(list)))
                    }
                    ("POST", "/repos/o/r/releases") => {
                        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
                        assert_eq!(v["make_latest"], "false", "the launcher installer stays the latest release");
                        let id = st.next_id;
                        st.next_id += 1;
                        st.releases.push((id, v["tag_name"].as_str().unwrap().to_owned()));
                        (201, json(serde_json::json!({ "id": id })))
                    }
                    ("DELETE", p) if p.starts_with("/repos/o/r/releases/assets/") => {
                        let aid = id_after("/repos/o/r/releases/assets/").unwrap();
                        st.assets.remove(&aid);
                        (204, vec![])
                    }
                    ("POST", p) if p.ends_with("/assets") => {
                        let rid = id_after("/repos/o/r/releases/").unwrap();
                        let name = query.strip_prefix("name=").unwrap().to_owned();
                        let id = st.next_id;
                        st.next_id += 1;
                        let size = body.len();
                        st.assets.insert(id, (rid, name, body));
                        (201, json(serde_json::json!({ "id": id, "size": size, "state": "uploaded" })))
                    }
                    _ => (404, json(serde_json::json!({ "message": format!("no route {method} {path}") }))),
                }
            };
            drop(st);
            let reason = if status < 300 { "OK" } else { "Error" };
            write!(stream, "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", out.len()).unwrap();
            if method != "HEAD" {
                stream.write_all(&out).unwrap();
            }
        }
    });
    (format!("http://{addr}"), state)
}

/// The launcher publishes through the GitHub API: creates the release,
/// uploads every part with progress, replaces a part an earlier run left
/// half-uploaded, and commits the manifest last. A manifest changed on GitHub
/// meanwhile is not overwritten.
#[test]
fn publishes_through_github_api() {
    const BETA: &str = "build/manifest-beta.json";
    const RELEASE: &str = "build/manifest.json";
    use lyno_core::github::GitHub;
    use lyno_core::release::Event;
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let out = tmp.path().join("out");
    author_instance(&author);
    let (root, gh) = fake_github("tok");
    let download = format!("{root}/download");
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let built = build(&author, &options("1.0.0", &format!("{download}/build-1.0.0"), &out, None), &mut no_info, &mut |_| {}).unwrap();
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built.manifest).unwrap()).unwrap();

    let err = GitHub::with_roots("o/r", "wrong", &root, &root).check_access().unwrap_err().to_string();
    assert!(err.contains("401") && err.contains("wrong or expired"), "{err}");
    let mut host = GitHub::with_roots("o/r", "tok", &root, &root);
    host.check_access().unwrap();

    let opts = PublishOptions { out: &out, download_root: &download };
    let no = AtomicBool::new(false);
    let events = std::sync::Mutex::new(Vec::new());
    let live = publish(&mut host, &opts, &Downloader::new(), &no, &mut |_| true, &|e| events.lock().unwrap().push(e)).unwrap();
    assert_eq!(live, built.manifest);
    let total: u64 = built.assets.iter().map(|a| a.size).sum();
    assert!(events.lock().unwrap().contains(&Event::UploadBytes { done: total, total }), "upload progress reaches the end");
    {
        let st = gh.lock().unwrap();
        assert_eq!(st.assets.len(), built.assets.len());
        assert_eq!(Manifest::from_json(std::str::from_utf8(&st.manifests[BETA].1).unwrap()).unwrap(), built.manifest);
        assert!(!st.manifests.contains_key(RELEASE), "beta is not release");
    }
    promote(&mut host, &Downloader::new(), &|_| {}).unwrap();
    {
        let st = gh.lock().unwrap();
        assert_eq!(st.manifests[BETA].1, st.manifests[RELEASE].1);
    }

    // 1.1.0: an earlier run created the release and left one part half-uploaded.
    write(&author, "mods/Archive Mod/archive/pc/mod/a.archive", &noise(200_000, 5));
    let m1 = built.manifest;
    let m1_published = m1.clone();
    let built = build(&author, &options("1.1.0", &format!("{download}/build-1.1.0"), &out, Some(m1)), &mut no_info, &mut |_| {}).unwrap();
    std::fs::write(out.join("manifest.json"), serde_json::to_string(&built.manifest).unwrap()).unwrap();
    let half = &built.assets[0];
    {
        let mut st = gh.lock().unwrap();
        let (rid, aid) = (st.next_id, st.next_id + 1);
        st.next_id += 2;
        st.releases.push((rid, "build-1.1.0".into()));
        let data = std::fs::read(&half.path).unwrap();
        st.assets.insert(aid, (rid, half.file_name.clone(), data[..data.len() / 2].to_vec()));
        st.log.clear();
    }

    // Someone publishes from elsewhere while this publish is waiting for confirmation.
    let mut host = GitHub::with_roots("o/r", "tok", &root, &root);
    let mut meanwhile = |_: &Manifest| {
        gh.lock().unwrap().manifests.get_mut(BETA).unwrap().0 = "other".into();
        true
    };
    let err = publish(&mut host, &opts, &Downloader::new(), &no, &mut meanwhile, &|_| {}).unwrap_err().to_string();
    assert!(err.contains("changed on GitHub"), "{err}");
    let log = gh.lock().unwrap().log.clone();
    assert!(log.iter().any(|l| l.starts_with("DELETE /repos/o/r/releases/assets/")), "half-uploaded part replaced: {log:?}");
    assert!(!log.iter().any(|l| l == "POST /repos/o/r/releases"), "existing release reused: {log:?}");

    gh.lock().unwrap().log.clear();
    let mut host = GitHub::with_roots("o/r", "tok", &root, &root);
    publish(&mut host, &opts, &Downloader::new(), &no, &mut |_| true, &|_| {}).unwrap();
    {
        let st = gh.lock().unwrap();
        assert!(!st.log.iter().any(|l| l.starts_with("POST /repos/o/r/releases/")), "nothing uploaded again: {:?}", st.log);
        assert_eq!(Manifest::from_json(std::str::from_utf8(&st.manifests[BETA].1).unwrap()).unwrap().build_version, "1.1.0");
    }
    promote(&mut host, &Downloader::new(), &|_| {}).unwrap();

    // Earlier builds, to go back to: from the manifest's history on main.
    let builds = host.published_builds().unwrap();
    let versions: Vec<_> = builds.iter().map(|b| b.version.as_str()).collect();
    assert_eq!(versions, ["1.1.0", "1.0.0"]);
    assert_eq!(Manifest::from_json(&host.manifest_at(&builds[1].commit, Channel::Release).unwrap()).unwrap(), m1_published);

    // A build that only went to beta is there for the author, who follows that channel.
    let mut beta = built.manifest.clone();
    beta.build_version = "1.2.0".into();
    let beta_file = out.join("beta-1.2.0.json");
    std::fs::write(&beta_file, serde_json::to_string(&beta).unwrap()).unwrap();
    host.published_manifest(Channel::Beta).unwrap();
    host.push_manifest(Channel::Beta, "1.2.0", &beta_file).unwrap();
    let versions = |bs: &[lyno_core::github::PublishedBuild]| bs.iter().map(|b| (b.version.clone(), b.beta)).collect::<Vec<_>>();
    assert_eq!(versions(&host.published_builds().unwrap()), [("1.1.0".into(), false), ("1.0.0".into(), false)]);
    let author_builds = host.author_builds().unwrap();
    assert_eq!(versions(&author_builds), [("1.2.0".into(), true), ("1.1.0".into(), false), ("1.0.0".into(), false)]);
    assert_eq!(Manifest::from_json(&host.manifest_at(&author_builds[0].commit, Channel::Beta).unwrap()).unwrap(), beta);
}

/// A fake Nexus: the API answers and the CDN file are static files of `dir`,
/// named by request path (query string included).
fn fake_nexus(dir: &Path, base: &str, now: u64, zip: &[u8]) {
    let api = "v1/games/cyberpunk2077/mods";
    let file = |id: u64, cat: &str, version: &str, size: usize, at: u64| {
        format!(
            r#"{{"file_id":{id},"name":"Main File","version":"{version}","category_name":"{cat}","file_name":"mod-{id}.zip","size_in_bytes":{size},"uploaded_timestamp":{at},"description":"ignored"}}"#
        )
    };
    let files_42 = format!(
        r#"{{"files":[{},{}],"file_updates":[{{"old_file_id":10,"new_file_id":11,"old_file_name":"a","new_file_name":"b"}}]}}"#,
        file(10, "OLD_VERSION", "1.0", 1, 1),
        file(11, "MAIN", "1.1", zip.len(), 2)
    );
    write(dir, &format!("{api}/42/files.json"), files_42.as_bytes());
    write(dir, &format!("{api}/42.json"), br#"{"name":"Old Mod","version":"1.1","author":"someone","available":true}"#);
    let files_107 = format!(
        r#"{{"files":[{},{}],"file_updates":[{{"old_file_id":1,"new_file_id":2}}]}}"#,
        file(1, "OLD_VERSION", "1.35", 1, 1),
        file(2, "MAIN", "1.36", zip.len(), 2)
    );
    write(dir, &format!("{api}/107/files.json"), files_107.as_bytes());
    write(dir, &format!("{api}/107.json"), br#"{"name":"Cyber Engine Tweaks","version":"1.36"}"#);
    // A free account's link carries a key; without one the API refuses (no file: 404).
    let link = format!(r#"[{{"name":"Nexus CDN","short_name":"Nexus CDN","URI":"{base}/cdn/mod.zip"}}]"#);
    write(dir, &format!("{api}/42/files/11/download_link.json?key=abc&expires=99"), link.as_bytes());
    write(dir, &format!("{api}/107/files/2/download_link.json?key=abc&expires=99"), link.as_bytes());
    // 107 changed after its check below; 42 was recorded by the download.
    let updated = format!(r#"[{{"mod_id":107,"latest_file_update":{now},"latest_mod_activity":{now}}}]"#);
    write(dir, &format!("{api}/updated.json?period=1d"), updated.as_bytes());
    write(dir, "cdn/mod.zip", zip);
    // GraphQL answers by path too, whatever the query: requirements of both pages.
    let req = |id: u64, name: &str| format!(r#"{{"modId":"{id}","gameId":"3333","modName":"{name}","notes":"","url":"","externalRequirement":false}}"#);
    let node = |id: u64, reqs: &[String]| format!(r#"{{"modId":{id},"gameId":3333,"modRequirements":{{"nexusRequirements":{{"nodes":[{}]}}}}}}"#, reqs.join(","));
    let graphql = format!(
        r#"{{"data":{{"legacyModsByDomain":{{"nodes":[{},{}]}}}}}}"#,
        node(42, &[req(107, "Cyber Engine Tweaks")]),
        node(107, &[req(9999, "Missing Lib")])
    );
    write(dir, "v2/graphql", graphql.as_bytes());
}

fn mod_zip() -> Vec<u8> {
    let mut buf = std::io::Cursor::new(Vec::new());
    let mut w = zip::ZipWriter::new(&mut buf);
    w.start_file("Old Mod 1.1/archive/pc/mod/new.archive", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(b"new version").unwrap();
    w.start_file("Old Mod 1.1/readme.txt", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(b"dropped").unwrap();
    w.finish().unwrap();
    buf.into_inner()
}

#[test]
fn nexus_updates_are_tracked_and_installed_from_nxm_links() {
    use lyno_core::mod_install::{fetch, install, Context, Outcome, Target};
    use lyno_core::nexus::NexusApi;
    use lyno_core::nxm::NxmLink;
    use lyno_core::tracking::{check, needs, status, tracked_mods, Cache, Status};

    let tmp = tempfile::tempdir().unwrap();
    let user = Instance::new(tmp.path().join("user"));
    let root = user.root();
    write(root, "profiles/LYNO/modlist.txt", b"+Old Mod\r\n-LYNO USER MODS_separator\r\n+CET\r\n");
    write(root, "mods/CET/meta.ini", b"[General]\nmodid=107\nversion=1.35\ngameName=cyberpunk2077\n[installedFiles]\n1\\modid=107\n1\\fileid=1\n[LYNO]\nid=cet\n");
    write(root, "mods/CET/bin/x64/plugins/cyber_engine_tweaks.asi", b"cet");
    write(root, "mods/Old Mod/meta.ini", b"[General]\nmodid=42\nversion=1.0\ngameName=cyberpunk2077\n[installedFiles]\n1\\modid=42\n1\\fileid=10\n");
    write(root, "mods/Old Mod/archive/pc/mod/old.archive", b"old version");
    write(root, ".lyno/state.json", br#"{"buildVersion":"1.0.0","baseHash":"x","mods":{"cet":{"folder":"CET","hash":"h"}}}"#);

    let nexus_dir = tmp.path().join("nexus");
    std::fs::create_dir_all(&nexus_dir).unwrap();
    let (base, log) = serve(nexus_dir.clone());
    let now = 1_800_000_000;
    fake_nexus(&nexus_dir, &base, now, &mod_zip());
    let api = NexusApi::with_base(&base, "key");
    let downloader = Downloader::new();
    let never = || false;
    let player = Context { inst: &user, game: games::cyberpunk(), profile: "LYNO", author: false, manifest: None, now };

    // The player's own mod: the new file only goes to MO2's downloads, the
    // installed folder stays until the player drags the archive onto the list.
    let link = NxmLink::parse("nxm://cyberpunk2077/mods/42/files/11?key=abc&expires=99&user_id=1").unwrap();
    let mut progress = Vec::new();
    let (dl, outcome) = fetch(&api, &downloader, &player, &link, &never, &mut |p| progress.push(p)).unwrap().unwrap();
    assert_eq!(outcome, Outcome::Downloaded { replaces: Some("Old Mod".into()) });
    assert_eq!(dl.version.as_deref(), Some("1.1"));
    let folder = root.join("mods/Old Mod");
    assert_eq!(std::fs::read(folder.join("archive/pc/mod/old.archive")).unwrap(), b"old version");
    let archive = root.join("downloads/mod-11.zip");
    assert!(std::fs::read_to_string(root.join("downloads/mod-11.zip.meta")).unwrap().contains("installed=false"));
    // Dragged onto the list: it replaces the folder in place.
    let target = Target::Replace("Old Mod".into());
    assert_eq!(install(&user, games::cyberpunk(), "LYNO", &archive, &dl, &target).unwrap(), Outcome::Installed { folder: "Old Mod".into() });
    assert!(!folder.join("archive/pc/mod/old.archive").exists());
    assert_eq!(std::fs::read(folder.join("archive/pc/mod/new.archive")).unwrap(), b"new version");
    assert!(!folder.join("readme.txt").exists());
    let meta = ModMeta::load(&folder.join("meta.ini")).unwrap();
    assert_eq!((meta.file_id, meta.version.as_deref()), (Some(11), Some("1.1")));
    assert!(root.join("downloads/mod-11.zip").is_file() && root.join("downloads/mod-11.zip.meta").is_file());
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(list.entries.len(), 3, "updated in place, no new entry");

    // The build's mod is updated with the build, not from Nexus.
    let cet = NxmLink::parse("nxm://cyberpunk2077/mods/107/files/2?key=abc&expires=99").unwrap();
    let refused = fetch(&api, &downloader, &player, &cet, &never, &mut |_| {}).unwrap();
    assert_eq!(refused.unwrap_err().0, "CET");
    assert!(!log.lock().unwrap().iter().any(|r| r.contains("107/files/2/download_link")), "nothing downloaded");

    // Tracking: 42 was just recorded; 107 is asked for, and `updated.json` is
    // only needed for mods checked before.
    let (tracked, untracked) = tracked_mods(&user, games::cyberpunk(), "LYNO").unwrap();
    assert_eq!(tracked.iter().map(|t| (t.folder.as_str(), t.personal, t.managed)).collect::<Vec<_>>(), [("CET", false, true), ("Old Mod", true, false)]);
    assert!(untracked.is_empty());
    let mut cache = Cache::load(&Cache::path(&user));
    log.lock().unwrap().clear();
    check(&api, &mut cache, &tracked, now + 60, false, &never, &mut |_, _| {}).unwrap();
    let asked = log.lock().unwrap().clone();
    assert!(asked.iter().any(|r| r.ends_with("107/files.json")), "{asked:?}");
    assert!(!asked.iter().any(|r| r.ends_with("42/files.json")), "{asked:?}");
    let by_folder = |f: &str| status(tracked.iter().find(|t| t.folder == f).unwrap(), cache.get("cyberpunk2077", tracked.iter().find(|t| t.folder == f).unwrap().mod_id));
    assert!(matches!(by_folder("CET"), Status::Update { file: Some(ref f), .. } if f.file_id == 2));
    assert_eq!(by_folder("Old Mod"), Status::UpToDate);
    // Requirements of every page in one request: Old Mod's CET is there, CET's library isn't.
    assert_eq!(asked.iter().filter(|r| *r == "v2/graphql").count(), 1, "{asked:?}");
    let missing = |mod_id: u64| needs("cyberpunk2077", mod_id, cache.requirements("cyberpunk2077", mod_id).unwrap(), &tracked);
    assert!(missing(42).is_empty());
    assert_eq!(missing(107).iter().map(|n| n.requirement.name.as_str()).collect::<Vec<_>>(), ["Missing Lib"]);

    // A second check within the day asks only `updated.json`, which lists 107
    // as changed at `now`, before its check: nothing to fetch again.
    log.lock().unwrap().clear();
    check(&api, &mut cache, &tracked, now + 120, false, &never, &mut |_, _| {}).unwrap();
    assert_eq!(log.lock().unwrap().clone(), ["v1/games/cyberpunk2077/mods/updated.json?period=1d"]);

    // The author updates build mods; the [LYNO] id stays, so it is the same build mod.
    let author = Context { author: true, ..player };
    let (dl, outcome) = fetch(&api, &downloader, &author, &cet, &never, &mut |_| {}).unwrap().unwrap();
    assert_eq!(outcome, Outcome::Downloaded { replaces: Some("CET".into()) });
    let outcome = install(&user, games::cyberpunk(), "LYNO", &root.join("downloads/mod-2.zip"), &dl, &Target::Replace("CET".into())).unwrap();
    assert_eq!(outcome, Outcome::Installed { folder: "CET".into() });
    let meta = ModMeta::load(&root.join("mods/CET/meta.ini")).unwrap();
    assert_eq!((meta.file_id, meta.lyno_id.as_deref()), (Some(2), Some("cet")));

    // A new mod waits in the downloads too: nothing goes into `mods/` or the list by itself.
    let fresh = Instance::new(tmp.path().join("fresh"));
    write(fresh.root(), "profiles/LYNO/modlist.txt", b"-LYNO USER MODS_separator\r\n");
    let (dl, outcome) = fetch(&api, &downloader, &Context { inst: &fresh, ..player }, &link, &never, &mut |_| {}).unwrap().unwrap();
    assert_eq!(outcome, Outcome::Downloaded { replaces: None });
    assert!(!fresh.mods_dir().exists());
    assert_eq!(ModList::load(&fresh.modlist_path("LYNO")).unwrap().entries.len(), 1);
    let archive = fresh.root().join("downloads/mod-11.zip");
    let target = Target::New { personal: true, after: None, name: None };
    assert_eq!(install(&fresh, games::cyberpunk(), "LYNO", &archive, &dl, &target).unwrap(), Outcome::Installed { folder: "Old Mod - Main File".into() });

    // A build where CET is optional: the player may put their own version over it, and the build lets go of it.
    let pkg = r#"{"hash":"h","size":0,"parts":[]}"#;
    let m = Manifest::from_json(&format!(
        r#"{{"schema":3,"name":"B","buildVersion":"1.0.0","gameVersion":"2.31","mo2Version":"2.5.2","profile":"LYNO","base":{{"hash":"x","size":0,"parts":[]}},
        "mods":[{{"kind":"mod","id":"cet","name":"CET","enabled":true,"optional":true,"package":{pkg}}}]}}"#
    ))
    .unwrap();
    let own = Context { manifest: Some(&m), ..player };
    let (dl, outcome) = fetch(&api, &downloader, &own, &cet, &never, &mut |_| {}).unwrap().unwrap();
    assert_eq!(outcome, Outcome::Downloaded { replaces: Some("CET".into()) });
    let target = lyno_core::mod_install::target_for(&user, games::cyberpunk(), "LYNO", &dl, false, Some(&m), None).unwrap().unwrap();
    assert_eq!(target, Target::Own { folder: "CET".into(), id: "cet".into() });
    // A swap that fails (a file held open on Windows) leaves the build's files: the build keeps the mod.
    write(root, "mods/CET.lyno-old", b"in the way");
    assert!(install(&user, games::cyberpunk(), "LYNO", &root.join("downloads/mod-2.zip"), &dl, &target).is_err());
    let st = State::load(&state_path(&user)).unwrap();
    assert!(st.mods.contains_key("cet") && !st.removed.contains("cet"));
    std::fs::remove_file(root.join("mods/CET.lyno-old")).unwrap();
    install(&user, games::cyberpunk(), "LYNO", &root.join("downloads/mod-2.zip"), &dl, &target).unwrap();
    let st = State::load(&state_path(&user)).unwrap();
    assert!(!st.mods.contains_key("cet") && st.removed.contains("cet"));
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    let p = plan(&m, &st, &list);
    assert!(p.actions.is_empty() && p.modlist.get("CET").is_some(), "the player's version stays: {:?}", p.actions);
    lyno_core::install::restore_mod(&user, "cet").unwrap();
    let st = State::load(&state_path(&user)).unwrap();
    assert_eq!(plan(&m, &st, &list).actions, [Action::Install { id: "cet".into() }], "the build's version comes back over it");
}

#[test]
fn nexus_fomod_update_keeps_the_players_choice() {
    use lyno_core::fomod::{encode_saved, SavedGroup, SavedStep};
    use lyno_core::mod_install::{fetch, install, install_fomod, open_fomod, Context, Outcome, Target};
    use lyno_core::nexus::NexusApi;
    use lyno_core::nxm::NxmLink;

    let config = r#"<config><moduleName>Old Mod</moduleName><installSteps><installStep name="Size">
        <optionalFileGroups><group name="Size" type="SelectExactlyOne"><plugins order="Explicit">
        <plugin name="Small"><description/><files><folder source="small" destination="" /></files>
          <typeDescriptor><type name="Recommended" /></typeDescriptor></plugin>
        <plugin name="Large"><description/><files><folder source="large" destination="" /></files>
          <typeDescriptor><type name="Optional" /></typeDescriptor></plugin>
        </plugins></group></optionalFileGroups></installStep></installSteps></config>"#;
    let mut buf = std::io::Cursor::new(Vec::new());
    let mut w = zip::ZipWriter::new(&mut buf);
    for (name, data) in [
        ("Old Mod/fomod/ModuleConfig.xml", config.as_bytes()),
        ("Old Mod/small/archive/pc/mod/size.archive", b"small"),
        ("Old Mod/large/archive/pc/mod/size.archive", b"large"),
    ] {
        w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap();

    let tmp = tempfile::tempdir().unwrap();
    let user = Instance::new(tmp.path().join("user"));
    let root = user.root();
    write(root, "profiles/LYNO/modlist.txt", b"-Old Mod\r\n-LYNO USER MODS_separator\r\n");
    // Installed before with "Large", not the recommended option.
    let saved = encode_saved(&[SavedStep { step: "Size".into(), groups: vec![SavedGroup { group: "Size".into(), plugins: vec!["Large".into()] }] }]);
    let meta = format!("[General]\nmodid=42\nversion=1.0\ngameName=cyberpunk2077\n[installedFiles]\n1\\modid=42\n1\\fileid=10\n[LYNO]\nfomod={saved}\n");
    write(root, "mods/Old Mod/meta.ini", meta.as_bytes());
    write(root, "mods/Old Mod/archive/pc/mod/size.archive", b"large, old");

    let nexus_dir = tmp.path().join("nexus");
    std::fs::create_dir_all(&nexus_dir).unwrap();
    let (base, _log) = serve(nexus_dir.clone());
    let now = 1_800_000_000;
    fake_nexus(&nexus_dir, &base, now, &buf.into_inner());
    let api = NexusApi::with_base(&base, "key");
    let player = Context { inst: &user, game: games::cyberpunk(), profile: "LYNO", author: false, manifest: None, now };

    let link = NxmLink::parse("nxm://cyberpunk2077/mods/42/files/11?key=abc&expires=99").unwrap();
    let (dl, outcome) = fetch(&api, &Downloader::new(), &player, &link, &|| false, &mut |_| {}).unwrap().unwrap();
    assert_eq!(outcome, Outcome::Downloaded { replaces: Some("Old Mod".into()) });
    let target = Target::Replace("Old Mod".into());
    let outcome = install(&user, games::cyberpunk(), "LYNO", &root.join("downloads/mod-11.zip"), &dl, &target).unwrap();
    let Outcome::Fomod { archive, target } = outcome else { panic!("{outcome:?}") };
    assert_eq!(std::fs::read(root.join("mods/Old Mod/archive/pc/mod/size.archive")).unwrap(), b"large, old", "untouched until the choice");

    let fomod = open_fomod(&user, games::cyberpunk(), &archive, &target).unwrap();
    let previous = fomod.previous.clone().expect("the old choice");
    let outcome = install_fomod(&user, "LYNO", &fomod, &dl, &target, &previous).unwrap();
    assert_eq!(outcome, Outcome::Installed { folder: "Old Mod".into() });
    assert_eq!(std::fs::read(root.join("mods/Old Mod/archive/pc/mod/size.archive")).unwrap(), b"large");
    let meta = ModMeta::load(&root.join("mods/Old Mod/meta.ini")).unwrap();
    assert_eq!((meta.file_id, meta.lyno_fomod.as_deref()), (Some(11), Some(saved.as_str())));
    let list = ModList::load(&user.modlist_path("LYNO")).unwrap();
    assert_eq!(list.render(), "# This file was automatically generated by Mod Organizer.\r\n-Old Mod\r\n-LYNO USER MODS_separator\r\n", "same place, still off");
    assert!(std::fs::read_to_string(root.join("downloads/mod-11.zip.meta")).unwrap().contains("installed=true"));
}

/// Author fields travel in the manifest without downloading unchanged mod payloads.
#[test]
fn edited_metadata_and_dependencies_reach_players_without_repacking() {
    use lyno_core::author::{metadata, save_metadata};
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let out = tmp.path().join("out");
    let release = tmp.path().join("release");
    author_instance(&author);
    let (base_url, _) = serve(release.clone());
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let first = build(&author, &options("1.0.0", &base_url, &out, None), &mut no_info, &mut |_| {}).unwrap();
    upload(&first, &release);
    let inst = Instance::new(tmp.path().join("player"));
    install(&inst, &first.manifest);
    let source = Instance::new(&author);
    let mut value = metadata(&source, "LYNO", Some(&first.manifest)).unwrap().into_iter().find(|r| r.folder == "Archive Mod").unwrap().metadata;
    value.title = "Архивный мод".into();
    value.description = "Нужен только CET".into();
    value.author = "Автор".into();
    value.requires = vec!["cet".into()];
    save_metadata(&source, "LYNO", "Archive Mod", &value).unwrap();
    assert_eq!(pending(&source, &first.manifest).unwrap().metadata, ["Archive Mod"]);
    let second = build(&author, &options("1.1.0", &base_url, &out, Some(first.manifest.clone())), &mut no_info, &mut |_| {}).unwrap();
    assert_eq!(second.manifest.mod_specs().find(|m| m.id == "archive-mod").unwrap().package,
        first.manifest.mod_specs().find(|m| m.id == "archive-mod").unwrap().package);
    upload(&second, &release);
    install(&inst, &second.manifest);
    let player_meta = ModMeta::load(&inst.mods_dir().join("Archive Mod/meta.ini")).unwrap();
    assert_eq!(player_meta.lyno_requires, ["cet"]);
    assert_eq!(player_meta.lyno_title.as_deref(), Some("Архивный мод"));
    assert_eq!(player_meta.lyno_description.as_deref(), Some("Нужен только CET"));
    assert!(player_meta.lyno_optional);
    assert_eq!(pending(&inst, &second.manifest).unwrap(), Pending::default());
    let json = serde_json::to_string(&second.manifest).unwrap();
    assert_eq!(Manifest::from_json(&json).unwrap(), second.manifest);
    let state = State::load(&state_path(&inst)).unwrap();
    let mut list = ModList::load(&inst.modlist_path("LYNO")).unwrap();
    // Use an optional CET to exercise dependency protection, independently of the core lock.
    let mut optional = second.manifest.clone();
    for entry in &mut optional.mods { if let lyno_core::manifest::ModEntry::Mod(m) = entry { m.optional = true; } }
    assert!(set_enabled(&optional, &state, &mut list, "cet", false).is_err());
    assert!(lyno_core::install::remove_mod(&inst, &optional, "cet").is_err());
    set_enabled(&optional, &state, &mut list, "archive-mod", false).unwrap();
    list.save(&inst.modlist_path("LYNO")).unwrap();
    lyno_core::install::remove_mod(&inst, &optional, "cet").unwrap();
    // The author's next release cannot enable a mod with a disabled dependency.
    let mut source_list = ModList::load(&source.modlist_path("LYNO")).unwrap();
    source_list.entries.iter_mut().find(|e| e.name == "CET").unwrap().state = EntryState::Disabled;
    source_list.save(&source.modlist_path("LYNO")).unwrap();
    assert!(build(&author, &options("1.2.0", &base_url, &out, Some(second.manifest)), &mut no_info, &mut |_| {}).is_err());
}

/// A modpack for another game than Cyberpunk: SMAPI mods, each a folder with `manifest.json`, `config.json`
/// the player's settings. The manifest names its game; an installer for another game refuses it.
#[test]
fn stardew_modpack_builds_installs_and_updates() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    write(&author, "ModOrganizer.exe", b"MZ fake");
    write(&author, "portable.txt", b"");
    write(&author, "ModOrganizer.ini", b"[General]\r\ngameName=Stardew Valley\r\n");
    write(&author, "profiles/Farm/modlist.txt", b"+Content Patcher\r\n+Expanded\r\n");
    write(&author, "mods/Expanded/Expanded/manifest.json", b"{\"Name\":\"Expanded\"}");
    write(&author, "mods/Expanded/Expanded/assets/map.tmx", &noise(50_000, 3));
    write(&author, "mods/Content Patcher/ContentPatcher/manifest.json", b"{\"Name\":\"CP\"}");
    write(&author, "mods/Content Patcher/ContentPatcher/config.json", b"author");
    let (base_url, _) = serve(release.clone());
    let out = tmp.path().join("out");
    let stardew = games::built_in_game("stardewvalley").unwrap();
    let opts = |version: &str, previous| BuildOptions {
        game: stardew,
        name: "Farm".into(),
        profile: "Farm".into(),
        game_version: "1.6.15".into(),
        ..options(version, &base_url, &out, previous)
    };
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let built = build(&author, &opts("1.0.0", None), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m1 = built.manifest;
    assert_eq!(m1.game, "stardewvalley");
    assert_eq!(m1.game_exe, None, "Stardew's versions are no CD Projekt patches");

    let user = Instance::new(tmp.path().join("player"));
    let apply = |game, manifest: &Manifest| {
        let state = State::load(&state_path(&user)).unwrap();
        let p = plan(manifest, &state, &ModList::load(&user.modlist_path("Farm")).unwrap_or_default());
        Installer { inst: &user, game, manifest, downloader: &Downloader::new(), cancel: &AtomicBool::new(false) }.apply(&p, &mut |_| {})
    };
    let err = apply(games::cyberpunk(), &m1).unwrap_err().to_string();
    assert!(err.contains("Stardew Valley"), "{err}");
    apply(stardew, &m1).unwrap();
    let config = user.root().join("mods/Content Patcher/ContentPatcher/config.json");
    assert_eq!(std::fs::read(&config).unwrap(), b"author");
    std::fs::write(&config, "player").unwrap();

    write(&author, "mods/Expanded/Expanded/assets/map.tmx", &noise(50_000, 4));
    write(&author, "mods/Content Patcher/ContentPatcher/config.json", b"author v2");
    let built = build(&author, &opts("1.1.0", Some(m1.clone())), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    apply(stardew, &built.manifest).unwrap();
    assert_eq!(std::fs::read(user.root().join("mods/Expanded/Expanded/assets/map.tmx")).unwrap(), noise(50_000, 4));
    assert_eq!(std::fs::read(&config).unwrap(), b"player");

    let mut cyberpunk_build = m1;
    cyberpunk_build.game = "cyberpunk2077".into();
    let Err(err) = build(&author, &opts("1.2.0", Some(cyberpunk_build)), &mut no_info, &mut |_| {}) else { panic!("built over a Cyberpunk build") };
    let err = err.to_string();
    assert!(err.contains("cyberpunk2077"), "{err}");
}

#[test]
fn noita_portable_instance_installs_mods_with_their_original_folder_names() {
    use lyno_core::mod_install::{install, Download, Outcome, Target};
    use lyno_core::mo2::{create_portable, game_executable, DEFAULT_PROFILE};

    let tmp = tempfile::tempdir().unwrap();
    let zip = |name: &str, entries: &[(&str, &[u8])]| {
        let path = tmp.path().join(name);
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for &(name, data) in entries {
            writer.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        path
    };

    let game = games::built_in_game("noita").expect("Noita is in the game catalog");
    assert_eq!(game.nexus, "noita");
    assert_eq!(game.detect.steam_id(), Some(881100));
    let game_dir = tmp.path().join("game");
    write(&game_dir, "noita.exe", b"MZ fake");
    assert!(game.detect.is_game_dir(&game_dir));
    assert_eq!(game.detect.process_name(), "noita.exe");

    let inst = Instance::new(tmp.path().join("instance"));
    let mo2 = zip("mo2.zip", &[("ModOrganizer.exe", b"MZ fake"), ("plugins/basic_games/__init__.py", b"")]);
    create_portable(&inst, game, &mo2, Some(&game_dir)).unwrap();
    let plugin = std::fs::read_to_string(inst.root().join("plugins/basic_games/games/game_noita.py")).unwrap();
    assert!(plugin.contains("GameDataPath = \"mods\""));
    assert_eq!(game_executable(game, false), "Noita");
    assert!(std::fs::read_to_string(inst.ini_path()).unwrap().contains("gameName=Noita\r\n"));

    let archive = zip("Map Tools.zip", &[
        ("release/mods/noitamap/mod.xml", b"<Mod />"),
        ("release/mods/noitamap/init.lua", b"mod script"),
    ]);
    let target = Target::New { personal: true, after: None, name: None };
    let download = Download::from_file(game, &archive);
    let outcome = install(&inst, game, DEFAULT_PROFILE, &archive, &download, &target).unwrap();
    assert_eq!(outcome, Outcome::Installed { folder: "Map Tools".into() });
    let installed = inst.mods_dir().join("Map Tools/noitamap");
    assert_eq!(std::fs::read(installed.join("mod.xml")).unwrap(), b"<Mod />");
    assert_eq!(std::fs::read(installed.join("init.lua")).unwrap(), b"mod script");
    let list = ModList::load(&inst.modlist_path(DEFAULT_PROFILE)).unwrap();
    assert_eq!(list.entries, [Entry::enabled("Map Tools")]);
    assert!(!game_dir.join("mods/noitamap").exists());

    let invalid = zip("Loose files.zip", &[("init.lua", b"mod script")]);
    let download = Download::from_file(game, &invalid);
    let outcome = install(&inst, game, DEFAULT_PROFILE, &invalid, &download, &target).unwrap();
    assert!(matches!(outcome, Outcome::Manual { .. }));
}

#[test]
fn witcher3_modpack_ships_no_compiled_scripts_and_keeps_the_players_filelists() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    let filelist = "bin/config/r4game/user_config_matrix/pc/dx12filelist.txt";
    write(&author, "ModOrganizer.exe", b"MZ fake");
    write(&author, "portable.txt", b"");
    write(&author, "ModOrganizer.ini", b"[General]\r\ngameName=The Witcher 3: Wild Hunt\r\n");
    write(&author, "profiles/Path/modlist.txt", b"+Merged Files\r\n+Friendly HUD\r\n");
    write(&author, "profiles/Path/user.settings", b"author's graphics");
    write(&author, "mods/Friendly HUD/mods/modFriendlyHUD/content/scripts/game/hud.ws", &noise(20_000, 1));
    write(&author, "mods/Friendly HUD/bin/config/r4game/user_config_matrix/pc/modFriendlyHUD.xml", b"<menu/>");
    write(&author, &format!("mods/Friendly HUD/{filelist}"), b"modFriendlyHUD.xml;");
    write(&author, "mods/Merged Files/mods/mod0000_MergedFiles/content/scripts/game/hud.ws", b"merged");
    write(&author, "mods/Merged Files/content/content0/x64.final.redscripts", b"compiled by the author's game");
    let (base_url, _) = serve(release.clone());
    let out = tmp.path().join("out");
    let witcher = games::built_in_game("witcher3").unwrap();
    let opts = |version: &str, previous| BuildOptions {
        game: witcher,
        name: "Path".into(),
        profile: "Path".into(),
        game_version: "4.04".into(),
        ..options(version, &base_url, &out, previous)
    };
    let mut no_info = |_: &ModMeta| ModInfo::default();
    let built = build(&author, &opts("1.0.0", None), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m1 = built.manifest;
    assert_eq!(m1.game, "witcher3");

    let user = Instance::new(tmp.path().join("player"));
    let apply = |manifest: &Manifest| {
        let state = State::load(&state_path(&user)).unwrap();
        let p = plan(manifest, &state, &ModList::load(&user.modlist_path("Path")).unwrap_or_default());
        Installer { inst: &user, game: witcher, manifest, downloader: &Downloader::new(), cancel: &AtomicBool::new(false) }.apply(&p, &mut |_| {})
    };
    apply(&m1).unwrap();
    let merged = user.root().join("mods/Merged Files");
    assert_eq!(std::fs::read(merged.join("mods/mod0000_MergedFiles/content/scripts/game/hud.ws")).unwrap(), b"merged");
    assert!(!merged.join("content/content0/x64.final.redscripts").exists(), "the game compiles its own");
    assert!(!user.root().join("profiles/Path/user.settings").exists(), "graphics are the player's");
    let players_filelist = user.root().join("mods/Friendly HUD").join(filelist);
    std::fs::write(&players_filelist, "modFriendlyHUD.xml;\nmodMine.xml;").unwrap();

    write(&author, "mods/Friendly HUD/mods/modFriendlyHUD/content/scripts/game/hud.ws", &noise(20_000, 2));
    let built = build(&author, &opts("1.1.0", Some(m1)), &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    apply(&built.manifest).unwrap();
    let hud = user.root().join("mods/Friendly HUD/mods/modFriendlyHUD/content/scripts/game/hud.ws");
    assert_eq!(std::fs::read(hud).unwrap(), noise(20_000, 2));
    assert_eq!(std::fs::read_to_string(&players_filelist).unwrap(), "modFriendlyHUD.xml;\nmodMine.xml;");
}

#[test]
fn slim_base_installs_official_mo2_upgrades_from_legacy_and_skips_disabled_optional_mods() {
    let tmp = tempfile::tempdir().unwrap();
    let author = tmp.path().join("author");
    let release = tmp.path().join("release");
    std::fs::create_dir_all(&release).unwrap();

    let mo2_archive = release.join("Mod.Organizer-2.5.2.zip");
    {
        let mut w = zip::ZipWriter::new(std::fs::File::create(&mo2_archive).unwrap());
        for (name, bytes) in [
            ("MO2/ModOrganizer.exe", &b"MZ official 2.5.2"[..]),
            ("MO2/uibase.dll", &b"official uibase"[..]),
            ("MO2/dlls/Qt6Core.dll", &b"qt6core"[..]),
        ] {
            w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(bytes).unwrap();
        }
        w.finish().unwrap();
    }
    let mo2_size = std::fs::metadata(&mo2_archive).unwrap().len();

    write(&author, "ModOrganizer.exe", b"MZ author");
    write(&author, "uibase.dll", b"author uibase");
    write(&author, "dlls/Qt6Core.dll", b"qt6core");
    write(&author, "portable.txt", b"");
    write(&author, "ModOrganizer.ini", b"[General]\r\ngamePath=@ByteArray(D:/Author/Cyberpunk 2077)\r\n[Settings]\r\nstyle=Cyberpunk-2077.qss\r\n");
    write(&author, "stylesheets/Cyberpunk-2077.qss", b"/* cp */");
    write(&author, "stylesheets/Cyberpunk-2077/icon.svg", b"<svg/>");
    write(&author, "stylesheets/Transparent-Style/Starfield.png", b"unused wallpaper");
    write(&author, "VramRipperdoc.exe", b"stray tool");
    write(&author, "VRAM-RipperDoc-Report.json", b"{}");
    write(&author, "profiles/LYNO/settings.ini", b"[General]\r\nLocalSettings=false\r\n");
    write(&author, "profiles/LYNO/create_FINAL_mo2_separators.ps1", b"# stray");
    write(&author, "profiles/LYNO/modlist.txt", b"-Optional Off\r\n+Core Mod\r\n-Core_separator\r\n");
    write(&author, "mods/Core_separator/meta.ini", b"[LYNO]\ncore=true\n");
    write(&author, "mods/Core Mod/meta.ini", b"[General]\nmodid=1\n");
    write(&author, "mods/Core Mod/r6/scripts/core.reds", b"core");
    write(&author, "mods/Core Mod/r6/scripts/hidden.reds.mohidden", b"hidden");
    write(&author, "mods/Optional Off/meta.ini", b"[General]\nmodid=2\n[LYNO]\noptional=true\n");
    write(&author, "mods/Optional Off/archive/pc/mod/off.archive", b"disabled payload");

    let (base_url, requests) = serve(release.clone());
    let out = tmp.path().join("out");
    let mo2_spec = lyno_core::manifest::Mo2Spec { url: format!("{base_url}/Mod.Organizer-2.5.2.zip"), size: mo2_size };
    let mut no_info = |_: &ModMeta| ModInfo::default();

    let slim_opts = BuildOptions { mo2_source: Some(mo2_spec.clone()), ..options("2.0.0", &base_url, &out, None) };
    let built = build(&author, &slim_opts, &mut no_info, &mut |_| {}).unwrap();
    upload(&built, &release);
    let m2 = built.manifest;
    assert_eq!(m2.schema, lyno_core::manifest::SCHEMA_VERSION);
    assert_eq!(m2.mo2.as_ref(), Some(&mo2_spec));
    assert!(check_published(&m2, &Downloader::new(), &|_, _| {}).is_empty());

    let fresh = Instance::new(tmp.path().join("fresh"));
    let dl = Downloader::new();
    let cancel = AtomicBool::new(false);
    let p = plan(&m2, &State::default(), &ModList::default());
    assert_eq!(p.actions, [Action::Mo2, Action::Base, Action::Install { id: "core-mod".into() }]);
    Installer { inst: &fresh, game: games::cyberpunk(), manifest: &m2, downloader: &dl, cancel: &cancel }.apply(&p, &mut |_| {}).unwrap();
    assert_eq!(std::fs::read(fresh.exe()).unwrap(), b"MZ official 2.5.2");
    assert!(fresh.root().join("stylesheets/Cyberpunk-2077.qss").is_file());
    assert!(!fresh.root().join("stylesheets/Transparent-Style/Starfield.png").exists());
    assert!(!fresh.root().join("VramRipperdoc.exe").exists());
    assert!(!fresh.root().join("profiles/LYNO/create_FINAL_mo2_separators.ps1").exists());
    assert!(!fresh.mods_dir().join("Core Mod/r6/scripts/hidden.reds.mohidden").exists());
    assert!(!fresh.mods_dir().join("Optional Off").exists());
    assert!(ModList::load(&fresh.modlist_path("LYNO")).unwrap().get("Optional Off").is_none());

    let mut st = State::load(&state_path(&fresh)).unwrap();
    let cur = ModList::load(&fresh.modlist_path("LYNO")).unwrap();
    assert!(plan(&m2, &st, &cur).is_up_to_date());
    assert!(verify(&fresh, games::cyberpunk(), &st, &cancel, &mut |_| {}).unwrap().damaged.is_empty());

    lyno_core::plan::request_enable(&m2, &mut st, "optional-off").unwrap();
    st.save(&state_path(&fresh)).unwrap();
    let p_lazy = plan(&m2, &st, &cur);
    assert_eq!(p_lazy.actions, [Action::Install { id: "optional-off".into() }]);
    Installer { inst: &fresh, game: games::cyberpunk(), manifest: &m2, downloader: &dl, cancel: &cancel }.apply(&p_lazy, &mut |_| {}).unwrap();
    assert!(fresh.mods_dir().join("Optional Off/archive/pc/mod/off.archive").is_file());
    assert_eq!(ModList::load(&fresh.modlist_path("LYNO")).unwrap().get("Optional Off").unwrap().state, EntryState::Enabled);

    let legacy = Instance::new(tmp.path().join("legacy"));
    let legacy_opts = options("1.0.0", &base_url, &tmp.path().join("out-legacy"), None);
    let legacy_built = build(&author, &legacy_opts, &mut no_info, &mut |_| {}).unwrap();
    upload(&legacy_built, &release);
    let m1 = legacy_built.manifest;
    assert!(m1.mo2.is_none());
    let p1 = plan(&m1, &State::default(), &ModList::default());
    Installer { inst: &legacy, game: games::cyberpunk(), manifest: &m1, downloader: &dl, cancel: &cancel }.apply(&p1, &mut |_| {}).unwrap();
    std::fs::write(lyno_core::install::installed_manifest_path(&legacy), serde_json::to_string(&m1).unwrap()).unwrap();
    write(legacy.root(), "VramRipperdoc.exe", b"old stray");
    let mut legacy_state = State::load(&state_path(&legacy)).unwrap();
    legacy_state.base_files.push("VramRipperdoc.exe".into());
    legacy_state.save(&state_path(&legacy)).unwrap();

    requests.lock().unwrap().clear();
    let cur_legacy = ModList::load(&legacy.modlist_path("LYNO")).unwrap();
    let adopted = lyno_core::install::load_state(&legacy, &m2, &cur_legacy).unwrap();
    let p_up = plan(&m2, &adopted, &cur_legacy);
    assert!(!p_up.actions.contains(&Action::Mo2));
    Installer { inst: &legacy, game: games::cyberpunk(), manifest: &m2, downloader: &dl, cancel: &cancel }.apply(&p_up, &mut |_| {}).unwrap();
    assert!(legacy.exe().is_file());
    assert!(legacy.root().join("dlls/Qt6Core.dll").is_file());
    assert!(!legacy.root().join("VramRipperdoc.exe").exists());
    assert!(!requests.lock().unwrap().iter().any(|r| r.contains("Mod.Organizer-2.5.2.zip")));
}
