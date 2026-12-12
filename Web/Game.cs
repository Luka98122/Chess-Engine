using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Text;
using ChessEngine;

namespace ChessWeb;

/// <summary>
/// One game against the engine: the board, the move history, the rules the engine library leaves to
/// its host (threefold repetition, insufficient material, move notation) and a time-limited search
/// built on Bot.Search.
/// </summary>
public static class Game
{
    public const string StartFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    private const int Infinity = 2000000;
    private const int MateScore = 29000;
    private const string PieceChars = "PNBRQKpnbrqk";

    private static Board board = new Board();
    private static readonly List<ulong> keys = new();   // position key after every ply, start position first
    private static readonly List<Move> played = new();
    private static readonly List<string> sans = new();
    private static string searchJson = "null";
    private static bool initialised;

    private static void EnsureInit()
    {
        if (initialised) return;
        EngineHelpers.init();
        initialised = true;
        Load(StartFen, out _);
    }

    private static bool Load(string fen, out string error)
    {
        Board b = new Board();
        if (!EngineHelpers.TryLoadFen(b, fen, out error)) return false;
        b.ZobristKey = b.GenerateKey();
        board = b;
        keys.Clear(); played.Clear(); sans.Clear();
        keys.Add(b.ZobristKey);
        searchJson = "null";
        return true;
    }

    public static string NewGame(string fen)
    {
        EnsureInit();
        if (!Load(string.IsNullOrWhiteSpace(fen) ? StartFen : fen, out string error))
            return "{\"error\":" + Quote(error) + "}";
        return State();
    }

    public static string Play(int from, int to, int promotion)
    {
        EnsureInit();
        if (Status(out _) != "playing") return State();

        Span<Move> moves = stackalloc Move[218];
        int n = allMoves.GenerateAllLegalMoves(board, moves, board.SideToMove);
        for (int i = 0; i < n; i++)
        {
            Move m = moves[i];
            if (m.FromSquare != from || m.ToSquare != to) continue;
            if (m.IsPromotion && m.PromotedPieceType != promotion) continue;
            Apply(m);
            searchJson = "null";
            return State();
        }
        return "{\"error\":\"That move is not legal here.\"}";
    }

    public static string Undo(int plies)
    {
        EnsureInit();
        while (plies-- > 0 && played.Count > 0)
        {
            board.UnmakeMove();
            played.RemoveAt(played.Count - 1);
            sans.RemoveAt(sans.Count - 1);
            keys.RemoveAt(keys.Count - 1);
        }
        searchJson = "null";
        return State();
    }

    private static void Apply(Move m)
    {
        string san = San(m);
        board.MakeMove(m);
        played.Add(m);
        keys.Add(board.ZobristKey);

        Span<Move> replies = stackalloc Move[218];
        bool hasReply = allMoves.GenerateAllLegalMoves(board, replies, board.SideToMove) > 0;
        if (InCheck()) san += hasReply ? "+" : "#";
        sans.Add(san);
    }

    // ------------------------------------------------------------------ search

    /// <summary>
    /// Iterative deepening on top of Bot.Search, stopped by the clock. The move the engine picks is
    /// played on the board and the new state is returned, with what the search saw under "search".
    /// </summary>
    public static string Think(int timeMs, int maxDepth)
    {
        EnsureInit();
        if (Status(out _) != "playing") return State();

        Board sandbox = board.Clone();
        Span<Move> root = stackalloc Move[218];
        int n = allMoves.GenerateAllLegalMoves(sandbox, root, sandbox.SideToMove);
        if (n == 0) return State();

        // Captures and promotions first, the same ordering Bot.Think starts from.
        for (int i = 0; i < n - 1; i++)
        {
            int bestIdx = i;
            for (int j = i + 1; j < n; j++)
                if (Bot.ScoreMove(root[j]) > Bot.ScoreMove(root[bestIdx])) bestIdx = j;
            (root[i], root[bestIdx]) = (root[bestIdx], root[i]);
        }

        timeMs = Math.Clamp(timeMs, 20, 60000);
        maxDepth = Math.Clamp(maxDepth, 1, 32);

        long start = Stopwatch.GetTimestamp();
        Bot.Nodes = 0;
        Bot.Aborted = false;
        Bot.DeadlineTicks = start + (long)(timeMs / 1000.0 * Stopwatch.Frequency);

        Move best = root[0];
        int bestScore = 0;
        int depthReached = 0;

        for (int depth = 1; depth <= maxDepth; depth++)
        {
            int alpha = -Infinity, beta = Infinity;
            int iterBest = -Infinity, iterIdx = -1;

            for (int i = 0; i < n; i++)
            {
                sandbox.MakeMove(root[i]);
                int score = -Bot.Search(sandbox, depth - 1, -beta, -alpha);
                sandbox.UnmakeMove();
                if (Bot.Aborted) break; // this move's score is meaningless, drop it

                if (score > iterBest) { iterBest = score; iterIdx = i; }
                if (score > alpha) alpha = score;
            }

            // The previous best move is always searched first, so even a cut-short iteration is safe
            // to use: whatever beat it did so with a real score.
            if (iterIdx >= 0)
            {
                best = root[iterIdx];
                bestScore = iterBest;
                for (int k = iterIdx; k > 0; k--) root[k] = root[k - 1];
                root[0] = best;
            }
            if (Bot.Aborted) break;

            depthReached = depth;
            if (Math.Abs(iterBest) >= MateScore) break;                 // forced mate found
            if (ElapsedMs(start) > timeMs * 0.55) break;                // the next depth would not finish
        }

        long nodes = Bot.Nodes;
        double ms = ElapsedMs(start);
        Bot.DeadlineTicks = long.MaxValue;
        Bot.Aborted = false;

        int whiteScore = board.SideToMove == 0 ? bestScore : -bestScore;
        string san = San(best);
        Apply(best);

        var sb = new StringBuilder(160);
        sb.Append("{\"depth\":").Append(depthReached)
          .Append(",\"nodes\":").Append(nodes)
          .Append(",\"ms\":").Append(((int)ms).ToString(CultureInfo.InvariantCulture))
          .Append(",\"score\":").Append(whiteScore)
          .Append(",\"mate\":").Append(Math.Abs(bestScore) >= MateScore ? "true" : "false")
          .Append(",\"move\":").Append(Quote(san))
          .Append('}');
        searchJson = sb.ToString();
        return State();
    }

    private static double ElapsedMs(long start) =>
        (Stopwatch.GetTimestamp() - start) * 1000.0 / Stopwatch.Frequency;

    // ------------------------------------------------------------------ rules

    private static bool InCheck()
    {
        int king = BitOperations.TrailingZeroCount(board.Pieces[5 + 6 * board.SideToMove]);
        return board.IsSquareAttacked(king, 1 - board.SideToMove);
    }

    /// <summary>"playing", or how the game ended. winner is "w", "b" or "" for a draw.</summary>
    private static string Status(out string winner)
    {
        winner = "";
        Span<Move> moves = stackalloc Move[218];
        int n = allMoves.GenerateAllLegalMoves(board, moves, board.SideToMove);
        if (n == 0)
        {
            if (!InCheck()) return "stalemate";
            winner = board.SideToMove == 0 ? "b" : "w";
            return "checkmate";
        }
        if (board.HalfMoveClock >= 100) return "fifty";

        int same = 0;
        for (int i = 0; i < keys.Count; i++) if (keys[i] == board.ZobristKey) same++;
        if (same >= 3) return "threefold";

        if (InsufficientMaterial()) return "material";
        return "playing";
    }

    private static bool InsufficientMaterial()
    {
        // Any pawn, rook or queen can still mate.
        if ((board.Pieces[0] | board.Pieces[6] | board.Pieces[3] | board.Pieces[9] | board.Pieces[4] | board.Pieces[10]) != 0)
            return false;
        int minors = BitOperations.PopCount(board.Pieces[1] | board.Pieces[2] | board.Pieces[7] | board.Pieces[8]);
        return minors <= 1; // bare kings, or a single knight or bishop
    }

    // ------------------------------------------------------------------ notation

    private static string Sq(int sq) => new string(new[] { (char)('a' + sq % 8), (char)('1' + sq / 8) });

    /// <summary>Standard algebraic notation for a legal move in the current position (no check mark).</summary>
    private static string San(Move m)
    {
        if (m.IsCastle) return m.ToSquare % 8 == 6 ? "O-O" : "O-O-O";

        var sb = new StringBuilder(8);
        int kind = m.PieceType % 6;
        bool capture = m.IsCapture || m.IsEnPassant;

        if (kind == 0)
        {
            if (capture) sb.Append((char)('a' + m.FromSquare % 8));
        }
        else
        {
            sb.Append("PNBRQK"[kind]);

            // Another piece of the same kind that could also go there needs telling apart.
            Span<Move> moves = stackalloc Move[218];
            int n = allMoves.GenerateAllLegalMoves(board, moves, board.SideToMove);
            bool clash = false, sameFile = false, sameRank = false;
            for (int i = 0; i < n; i++)
            {
                Move o = moves[i];
                if (o.PieceType != m.PieceType || o.ToSquare != m.ToSquare || o.FromSquare == m.FromSquare) continue;
                clash = true;
                if (o.FromSquare % 8 == m.FromSquare % 8) sameFile = true;
                if (o.FromSquare / 8 == m.FromSquare / 8) sameRank = true;
            }
            if (clash)
            {
                if (!sameFile) sb.Append((char)('a' + m.FromSquare % 8));
                else if (!sameRank) sb.Append((char)('1' + m.FromSquare / 8));
                else sb.Append(Sq(m.FromSquare));
            }
        }

        if (capture) sb.Append('x');
        sb.Append(Sq(m.ToSquare));
        if (m.IsPromotion) sb.Append('=').Append("PNBRQK"[m.PromotedPieceType]);
        return sb.ToString();
    }

    private static string Fen()
    {
        var sb = new StringBuilder(90);
        for (int rank = 7; rank >= 0; rank--)
        {
            int empty = 0;
            for (int file = 0; file < 8; file++)
            {
                int piece = board.GetPieceTypeAtSquare(rank * 8 + file);
                if (piece < 0) { empty++; continue; }
                if (empty > 0) { sb.Append(empty); empty = 0; }
                sb.Append(PieceChars[piece]);
            }
            if (empty > 0) sb.Append(empty);
            if (rank > 0) sb.Append('/');
        }
        sb.Append(board.SideToMove == 0 ? " w " : " b ");
        string castling = "";
        if ((board.CastlingRights & 1) != 0) castling += "K";
        if ((board.CastlingRights & 2) != 0) castling += "Q";
        if ((board.CastlingRights & 4) != 0) castling += "k";
        if ((board.CastlingRights & 8) != 0) castling += "q";
        sb.Append(castling.Length == 0 ? "-" : castling);
        sb.Append(' ').Append(board.EnPassantSquare >= 0 ? Sq(board.EnPassantSquare) : "-");
        sb.Append(' ').Append(board.HalfMoveClock).Append(' ').Append(played.Count / 2 + 1);
        return sb.ToString();
    }

    // ------------------------------------------------------------------ state for the page

    public static string State()
    {
        EnsureInit();
        string status = Status(out string winner);

        var sb = new StringBuilder(2048);
        sb.Append("{\"fen\":").Append(Quote(Fen()));
        sb.Append(",\"turn\":\"").Append(board.SideToMove == 0 ? 'w' : 'b').Append('"');
        sb.Append(",\"status\":\"").Append(status).Append('"');
        sb.Append(",\"winner\":\"").Append(winner).Append('"');
        sb.Append(",\"check\":").Append(InCheck() ? "true" : "false");
        sb.Append(",\"king\":").Append(BitOperations.TrailingZeroCount(board.Pieces[5 + 6 * board.SideToMove]));
        sb.Append(",\"eval\":").Append(board.GetBoardEval());
        sb.Append(",\"ply\":").Append(played.Count);

        // 64 characters, a1 first: piece letter or '.'.
        sb.Append(",\"board\":\"");
        for (int sq = 0; sq < 64; sq++)
        {
            int piece = board.GetPieceTypeAtSquare(sq);
            sb.Append(piece < 0 ? '.' : PieceChars[piece]);
        }
        sb.Append('"');

        sb.Append(",\"last\":");
        if (played.Count == 0) sb.Append("null");
        else sb.Append('[').Append(played[^1].FromSquare).Append(',').Append(played[^1].ToSquare).Append(']');

        // Legal moves as [from, to, promotion]; promotion is 1..4 (N, B, R, Q) or -1.
        sb.Append(",\"moves\":[");
        if (status == "playing")
        {
            Span<Move> moves = stackalloc Move[218];
            int n = allMoves.GenerateAllLegalMoves(board, moves, board.SideToMove);
            for (int i = 0; i < n; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('[').Append(moves[i].FromSquare).Append(',').Append(moves[i].ToSquare).Append(',')
                  .Append(moves[i].IsPromotion ? moves[i].PromotedPieceType : -1).Append(']');
            }
        }
        sb.Append(']');

        sb.Append(",\"san\":[");
        for (int i = 0; i < sans.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(Quote(sans[i]));
        }
        sb.Append(']');

        sb.Append(",\"search\":").Append(searchJson);
        sb.Append('}');
        return sb.ToString();
    }

    private static string Quote(string s)
    {
        var sb = new StringBuilder(s.Length + 2);
        sb.Append('"');
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < ' ') sb.Append(' ');
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }

    // ------------------------------------------------------------------ self-check

    /// <summary>Counts every position reachable in `depth` plies: a standard move-generator check.</summary>
    public static string PerftReport(int depth)
    {
        EnsureInit();
        Board b = board.Clone();
        long start = Stopwatch.GetTimestamp();
        long nodes = Perft(b, Math.Clamp(depth, 1, 7));
        return "{\"depth\":" + depth + ",\"nodes\":" + nodes + ",\"ms\":" + (int)ElapsedMs(start) + "}";
    }

    private static long Perft(Board b, int depth)
    {
        Span<Move> moves = stackalloc Move[218];
        int n = allMoves.GenerateAllLegalMoves(b, moves, b.SideToMove);
        if (depth == 1) return n;
        long total = 0;
        for (int i = 0; i < n; i++)
        {
            b.MakeMove(moves[i]);
            total += Perft(b, depth - 1);
            b.UnmakeMove();
        }
        return total;
    }
}
