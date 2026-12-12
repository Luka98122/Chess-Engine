using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;

[assembly: SupportedOSPlatform("browser")]

namespace ChessWeb;

/// <summary>
/// The functions the page can call. Each returns a small JSON string (see Game.State).
/// They run inside a Web Worker, so a long Think() never freezes the page.
/// </summary>
public static partial class Api
{
    public static void Main() { }

    [JSExport]
    internal static string NewGame(string fen) => Game.NewGame(fen);

    [JSExport]
    internal static string GetState() => Game.State();

    [JSExport]
    internal static string Play(int from, int to, int promotion) => Game.Play(from, to, promotion);

    [JSExport]
    internal static string Think(int timeMs, int maxDepth) => Game.Think(timeMs, maxDepth);

    [JSExport]
    internal static string Undo(int plies) => Game.Undo(plies);

    [JSExport]
    internal static string Perft(int depth) => Game.PerftReport(depth);
}
