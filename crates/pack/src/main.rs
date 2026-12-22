//! `lyno-pack build` turns the author's MO2 instance into a release:
//! `out/manifest.json` plus `tar.zst` parts to upload to GitHub Releases.
//! `lyno-pack publish` uploads them and pushes the manifest.

mod publish;

use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

use clap::{Parser, Subcommand};
use lyno_core::manifest::{About, ChangelogEntry, Manifest};
use lyno_core::nexus::Nexus;
use lyno_core::package::PackOptions;
use lyno_core::publish::{build, BuildOptions};
use lyno_core::release::{github_download_root, release_tag, BETA_MANIFEST, PUBLISHED_MANIFEST};

#[derive(Parser)]
#[command(version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
#[allow(clippy::large_enum_variant, reason = "parsed once per run")]
enum Command {
    /// Pack an MO2 instance into a build release.
    Build {
        /// MO2 instance root (folder with ModOrganizer.exe).
        instance: PathBuf,
        #[arg(short, long, default_value = "LYNO")]
        profile: String,
        /// Build version, e.g. 1.4.0. The release tag is `build-<version>`.
        #[arg(long = "version", id = "build_version")]
        build_version: String,
        /// Required game version, e.g. 2.31.
        #[arg(long)]
        game_version: String,
        /// The game of the modpack: an id of a built-in game.
        #[arg(long, default_value = lyno_core::games::CYBERPUNK)]
        game: String,
        /// The modpack's name players see.
        #[arg(long, default_value = "LYNO//HARDWIRED")]
        name: String,
        #[arg(long, default_value = "2.5.2")]
        mo2_version: String,
        /// GitHub repository that hosts the releases.
        #[arg(long, default_value = "ItsLyno/Tessera")]
        repo: String,
        /// Previous manifest: unchanged mods are not re-uploaded. By default the
        /// manifest published in the repository (`build/manifest-beta.json` on `main`, else `build/manifest.json`).
        #[arg(long, conflicts_with = "fresh")]
        previous: Option<PathBuf>,
        /// Ignore the published manifest and pack and upload everything again.
        #[arg(long)]
        fresh: bool,
        /// Read every file instead of trusting cached hashes of unchanged files
        /// (`<instance>/.lyno/pack-cache.json`).
        #[arg(long)]
        no_cache: bool,
        /// Changelog line for this version; repeat for several.
        #[arg(short, long)]
        note: Vec<String>,
        /// Nexus API key to fill in mod authors (or NEXUS_API_KEY).
        #[arg(long, env = "NEXUS_API_KEY", hide_env_values = true)]
        nexus_key: Option<String>,
        #[arg(short, long, default_value = "out")]
        out: PathBuf,
        #[arg(long, default_value_t = 6)]
        zstd_level: i32,
        /// The build's description in the launcher's library; kept from the previous build when not given, "" removes it.
        #[arg(long)]
        description: Option<String>,
        /// The build's author shown in the library.
        #[arg(long)]
        author: Option<String>,
        #[arg(long)]
        cover: Option<String>,
        #[arg(long)]
        bundle_mo2: bool,
    },
    /// Upload the assets from `build` and push the manifest to the beta channel.
    ///
    /// Run inside the repository clone, on an up-to-date main. Safe to re-run
    /// after a failure: uploaded assets are skipped.
    Publish {
        /// Output folder of `lyno-pack build`.
        #[arg(short, long, default_value = "out")]
        out: PathBuf,
        #[arg(long, default_value = "ItsLyno/Tessera")]
        repo: String,
        /// Don't ask before pushing the manifest.
        #[arg(short, long)]
        yes: bool,
    },
    /// Release the beta build to everyone: copies the beta manifest, uploads nothing.
    Promote {
        #[arg(long, default_value = "ItsLyno/Tessera")]
        repo: String,
        /// Don't ask before pushing the manifest.
        #[arg(short, long)]
        yes: bool,
    },
}

fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Publish { out, repo, yes } => match publish::run(&publish::PublishArgs { out, repo, yes }) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => fail(e),
        },
        Command::Promote { repo, yes } => match publish::promote(&repo, yes) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => fail(e),
        },
        build @ Command::Build { .. } => build_cmd(build),
    }
}

fn build_cmd(command: Command) -> ExitCode {
    let Command::Build {
        instance,
        profile,
        build_version,
        game_version,
        game,
        name,
        mo2_version,
        repo,
        previous,
        fresh,
        no_cache,
        note,
        nexus_key,
        out,
        zstd_level,
        description,
        author,
        cover,
        bundle_mo2,
    } = command
    else {
        unreachable!()
    };

    let Some(game) = lyno_core::games::built_in_game(&game) else {
        let ids: Vec<&str> = lyno_core::games::built_in().iter().map(|g| g.id.as_str()).collect();
        return fail(format!("unknown game {game:?}, built in: {}", ids.join(", ")));
    };
    let previous = match load_previous(previous, fresh, &repo) {
        Ok(p) => p,
        Err(e) => return fail(e),
    };
    if previous.as_ref().is_some_and(|m| m.build_version == build_version) {
        return fail(format!("version {build_version} is already published, pass a new --version"));
    }
    let started = std::time::Instant::now();

    let mut changelog = Vec::new();
    if !note.is_empty() {
        changelog.push(ChangelogEntry { version: build_version.clone(), date: Some(today()), notes: note });
    }
    if let Some(prev) = &previous {
        changelog.extend(prev.changelog.iter().filter(|e| e.version != build_version).cloned());
    }

    let mo2_source = if bundle_mo2 {
        None
    } else {
        match lyno_core::publish::resolve_mo2_source(previous.as_ref(), &mo2_version) {
            Ok(spec) => Some(spec),
            Err(e) => return fail(format!("failed to resolve official MO2 {mo2_version}: {e} (pass --bundle-mo2 to pack MO2 inside base)")),
        }
    };
    let about = About::overlay(previous.as_ref().and_then(|m| m.about.clone()), About { description, author, cover });
    let opts = BuildOptions {
        game,
        name,
        profile,
        build_version: build_version.clone(),
        game_version,
        mo2_version,
        mo2_source,
        base_url: format!("{}/{}", github_download_root(&repo), release_tag(&build_version)),
        out_dir: out.clone(),
        previous,
        changelog,
        pack: PackOptions { zstd_level, ..Default::default() },
        hash_cache: !no_cache,
        cancel: None,
        about,
    };

    let mut nexus = Nexus::new(nexus_key);
    if !nexus.has_key() {
        eprintln!("note: no Nexus API key, authors are kept from the previous build (pass --nexus-key or NEXUS_API_KEY)");
    }
    // Timestamps show where a slow build spends its time (disk, antivirus, Nexus).
    let result =
        build(&instance, &opts, &mut |meta| nexus.info(opts.game, meta), &mut |msg| eprintln!("  {} {msg}", elapsed(started.elapsed())));
    let output = match result {
        Ok(o) => o,
        Err(e) => return fail(e.to_string()),
    };
    for w in nexus.warnings.iter().chain(&output.warnings) {
        eprintln!("warning: {w}");
    }

    let manifest_path = out.join("manifest.json");
    let json = serde_json::to_string_pretty(&output.manifest).expect("manifest serializes");
    if let Err(e) = std::fs::write(&manifest_path, json + "\n") {
        return fail(format!("{}: {e}", manifest_path.display()));
    }

    let upload: u64 = output.assets.iter().map(|a| a.size).sum();
    if !output.repacked.is_empty() {
        eprintln!();
        eprintln!("To upload:");
        for r in &output.repacked {
            let size = output.upload_size(&r.name);
            let why = if r.changed { "changed" } else { "new" };
            eprintln!("  {:<40} {why:<8} {:>8.1} MB", r.name, size as f64 / 1e6);
        }
    }
    eprintln!();
    eprintln!(
        "{} mods ({} core), {} new assets ({:.1} GB to upload), took {}",
        output.manifest.mod_specs().count(),
        output.manifest.mod_specs().filter(|m| !m.optional).count(),
        output.assets.len(),
        upload as f64 / 1e9,
        elapsed(started.elapsed())
    );
    eprintln!();
    eprintln!("Next step: upload and push the manifest to beta (in the repository clone, on an up-to-date main):");
    eprintln!("  lyno-pack publish --out {} --repo {repo}", out.display());
    ExitCode::SUCCESS
}

/// `--previous` file, else the newest manifest published on `main` (beta is
/// ahead of release), else nothing (first release, or `--fresh`).
fn load_previous(path: Option<PathBuf>, fresh: bool, repo: &str) -> Result<Option<Manifest>, String> {
    if fresh {
        eprintln!("note: --fresh, everything is packed and uploaded again");
        return Ok(None);
    }
    let (text, source) = match path {
        Some(p) => (std::fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()))?, p.display().to_string()),
        None => {
            let mut found = None;
            for file in [BETA_MANIFEST, PUBLISHED_MANIFEST] {
                let url = format!("https://raw.githubusercontent.com/{repo}/main/{file}");
                match ureq::get(&url).call() {
                    Ok(mut resp) => {
                        found = Some((resp.body_mut().read_to_string().map_err(|e| format!("{url}: {e}"))?, url));
                        break;
                    }
                    Err(ureq::Error::StatusCode(404)) => {}
                    // Never fall back to a full re-upload silently.
                    Err(e) => return Err(format!("{url}: {e} (pass --previous <file>, or --fresh to upload everything)")),
                }
            }
            let Some(found) = found else {
                eprintln!("note: no published manifest yet, packing everything");
                return Ok(None);
            };
            found
        }
    };
    let m = Manifest::from_json(&text).map_err(|e| format!("previous manifest {source}: {e}"))?;
    eprintln!("previous: build {} ({source})", m.build_version);
    Ok(Some(m))
}

fn elapsed(d: std::time::Duration) -> String {
    let s = d.as_secs();
    format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

fn fail(msg: impl std::fmt::Display) -> ExitCode {
    eprintln!("error: {msg}");
    ExitCode::FAILURE
}

/// UTC date as YYYY-MM-DD (days-to-civil, Howard Hinnant).
fn today() -> String {
    let days = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() / 86_400) as i64;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}
