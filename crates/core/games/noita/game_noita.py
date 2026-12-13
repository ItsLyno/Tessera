import mobase

from ..basic_game import BasicGame


class NoitaModDataChecker(mobase.ModDataChecker):
    def dataLooksValid(self, filetree: mobase.IFileTree) -> mobase.ModDataChecker.CheckReturn:
        if any(isinstance(entry, mobase.IFileTree) and entry.exists("mod.xml", mobase.IFileTree.FILE) for entry in filetree):
            return self.VALID
        return self.INVALID


class NoitaGame(BasicGame):
    Name = "Noita Support Plugin"
    Author = "Tessera"
    Version = "1.0.0"

    GameName = "Noita"
    GameShortName = "noita"
    GameNexusName = "noita"
    GameSteamId = 881100
    GameGogId = 1310457090
    GameBinary = "noita.exe"
    GameDataPath = "mods"

    def init(self, organizer: mobase.IOrganizer) -> bool:
        if not super().init(organizer):
            return False
        self._register_feature(NoitaModDataChecker())
        return True
