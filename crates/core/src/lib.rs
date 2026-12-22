//! Core logic for Tessera.
//!
//! The launcher never replaces MO2: it installs a portable MO2 instance
//! from packages published on GitHub Releases, keeps it updated, and
//! drives `ModOrganizer.exe` through its command line.

pub mod archive;
pub mod author;
pub mod backup;
pub mod bisect;
pub mod conflicts;
pub mod coop;
pub mod covers;
pub mod diagnose;
pub mod download;
pub mod error;
pub mod files;
pub mod fomod;
pub mod game;
pub mod games;
pub mod github;
pub mod hash;
pub mod hash_cache;
pub mod library;
pub mod history;
pub mod install;
pub mod manifest;
pub mod meta;
pub mod mo2;
pub mod mod_cards;
pub mod mod_install;
pub mod modlist;
pub mod nexus;
pub mod nexus_sso;
pub mod nxm;
pub mod package;
pub mod profiles;
pub mod plan;
pub mod prefetch;
pub mod publish;
pub mod release;
pub mod requires;
pub mod report;
pub mod rules;
mod settings_merge;
pub mod state;
pub mod tracking;
pub mod translate;
pub mod tree;
pub mod undo;
pub mod verify;
pub mod wizard;

pub use error::{Error, Result};
