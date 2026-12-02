(() => {
"use strict";

const CHESSCOM_BLACK_TURN = 2;
const EVAL_BAR_DESKTOP_MIN_WIDTH_PX = 960;
const EVAL_BAR_DESKTOP_WIDTH_PX = 30;
const EVAL_BAR_COMPACT_WIDTH_PX = 20;
const EVAL_BAR_GUTTER_PX = 10;
const AUTO_QUEUE_COOLDOWN_MS = 4000;
const AUTO_QUEUE_SCAN_DELAY_MS = 250;
const AUTO_QUEUE_RETRY_MS = 500;
const AUTO_QUEUE_MAX_ATTEMPTS = 60;
const AUTO_QUEUE_MAX_LABEL_LENGTH = 40;
const ENGINE_STOP_TIMEOUT_MS = 1000;
const DEFAULT_SEARCH_DEPTH = 3;
const STANDARD_STARTPOS_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const CHESSBOARD_SELECTOR = "wc-chess-board, chess-board";
const CLOCK_BOTTOM_SELECTOR = ".clock-bottom";
const SQUARE_RE = /^[a-h][1-8]$/;
const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const WEBSOCKET_URL_RE = /^wss?:\/\//i;

const EXTENSION_OPTION_KEY = {
  EngineWebSocketUrl: "option-url-api-stockfish",
  Depth: "option-depth",
  GoMovetime: "option-go-movetime",
  GoNodes: "option-go-nodes",
  EvaluationBar: "option-evaluation-bar",
  ShowHints: "option-show-hints",
  MoveAnalysis: "option-move-analysis",
  AutoQueue: "option-auto-queue",
  RematchFirst: "option-rematch-first",
  LegitAutoMove: "option-legit-auto-move",
  HumanLikeMoves: "option-human-like-moves",
  MovePace: "option-move-pace",
  PhysicalFloor: "option-physical-floor",
  TimingSpread: "option-timing-spread",
  ReflexMultiplier: "option-reflex-multiplier",
  OpeningMovesThreshold: "option-opening-moves-threshold",
  OpeningMultiplier: "option-opening-multiplier",
  ClockThreshold: "option-clock-threshold"
};

const SEARCH_GO_OPTION_KEYS = new Set([
  EXTENSION_OPTION_KEY.Depth,
  EXTENSION_OPTION_KEY.GoMovetime,
  EXTENSION_OPTION_KEY.GoNodes
]);

let nextOptionsRequestId = 0;

function requestExtensionOptions() {
  const pendingRequestId = nextOptionsRequestId++;
  return new Promise((resolve) => {
    const onOptionsResponse = (optionsEvent) => {
      if (optionsEvent.detail?.requestId === pendingRequestId) {
        window.removeEventListener("BetterMintSendOptions", onOptionsResponse);
        resolve(optionsEvent.detail.extensionOptions || {});
      }
    };
    window.addEventListener("BetterMintSendOptions", onOptionsResponse);
    window.dispatchEvent(
      new CustomEvent("BetterMintGetOptions", { detail: { requestId: pendingRequestId } })
    );
  });
}

function centipawnsToWinProbability(centipawns) {
  return 1 / (1 + Math.exp(-0.00368208 * centipawns));
}

function getEvalBarOffsetPx(viewportWidth) {
  const barWidth =
    viewportWidth >= EVAL_BAR_DESKTOP_MIN_WIDTH_PX
      ? EVAL_BAR_DESKTOP_WIDTH_PX
      : EVAL_BAR_COMPACT_WIDTH_PX;
  return barWidth + EVAL_BAR_GUTTER_PX;
}

function formatEvaluationDisplay(scoreValue, isMateScore) {
  if (isMateScore) {
    return {
      percentage: scoreValue < 0 ? 100 : 0,
      abbreviated: "M" + String(Math.abs(scoreValue)),
      isDark: scoreValue >= 0
    };
  }
  const absPawnAdvantage = Math.abs(scoreValue / 100);
  const percentage = Math.max(
    5,
    Math.min(95, (1 - centipawnsToWinProbability(scoreValue)) * 100)
  );
  let abbreviated;
  if (absPawnAdvantage < 0.05) {
    abbreviated = "0.0";
  } else if (absPawnAdvantage >= 9.95) {
    abbreviated = String(Math.round(absPawnAdvantage));
  } else {
    abbreviated = absPawnAdvantage.toFixed(1);
  }
  return {
    percentage,
    abbreviated,
    isDark: scoreValue >= 0
  };
}

function getRemainingPlayerTimeSeconds() {
  const clockText = document.querySelector(CLOCK_BOTTOM_SELECTOR)?.textContent.trim();
  if (!clockText) return null;
  const colonMatch = clockText.match(/(\d+):(\d{2})(?::(\d{2}))?(?:\.(\d+))?/);
  if (colonMatch) {
    const [, firstUnit, secondUnit, thirdUnit, fractionDigits] = colonMatch;
    const baseSeconds =
      thirdUnit !== undefined
        ? Number(firstUnit) * 3600 + Number(secondUnit) * 60 + Number(thirdUnit)
        : Number(firstUnit) * 60 + Number(secondUnit);
    return baseSeconds + (fractionDigits ? Number(`0.${fractionDigits}`) : 0);
  }
  const secondsMatch = clockText.match(/^(\d+(?:\.\d+)?)$/);
  return secondsMatch ? Number(secondsMatch[1]) : null;
}

function getExtensionOption(extension, optionKey) {
  return extension?.extensionOptions?.[optionKey];
}

function getPositiveFloatOption(extension, optionKey, fallbackValue) {
  const parsedValue = parseFloat(getExtensionOption(extension, optionKey));
  return parsedValue > 0 ? parsedValue : fallbackValue;
}

function getNonNegativeIntOption(extension, optionKey, fallbackValue = 0) {
  const parsedInt = parseInt(getExtensionOption(extension, optionKey), 10);
  return parsedInt >= 0 ? parsedInt : fallbackValue;
}

function hasUciOptionValue(optionValue) {
  return optionValue !== "" && optionValue !== undefined && optionValue !== null;
}

function getGameModeName(modeValue) {
  if (typeof modeValue === "string") return modeValue;
  return typeof modeValue?.name === "string" ? modeValue.name : null;
}

function measureChessboardRect(chessboardElement) {
  const innerBoardElement =
    chessboardElement.querySelector?.(".board, chess-board, svg.coordinates") ||
    chessboardElement.shadowRoot?.querySelector(".board, svg.coordinates");
  const boundingRect = (innerBoardElement || chessboardElement).getBoundingClientRect();
  if (boundingRect.width > boundingRect.height + 2 && boundingRect.height >= 50) {
    const boardSideLength = boundingRect.height;
    const horizontalInset = (boundingRect.width - boardSideLength) / 2;
    return {
      left: boundingRect.left + horizontalInset,
      top: boundingRect.top,
      bottom: boundingRect.bottom,
      width: boardSideLength,
      height: boardSideLength
    };
  }
  return boundingRect;
}

function isComputerPlayPage() {
  return (
    typeof window !== "undefined" &&
    /^\/play\/computer(?:\/|$)/i.test(window.location?.pathname || "")
  );
}

function matchesComputerQueueKeyword(buttonText) {
  return buttonText.includes("play again") || buttonText.includes("rematch");
}

function matchesQueueKeyword(buttonText, shouldMatchLeadingNew) {
  return GameController.AUTO_QUEUE_KEYWORDS.some((keyword) => {
    if (keyword === "new") {
      return shouldMatchLeadingNew ? /^new\b/.test(buttonText) : /\bnew\b/.test(buttonText);
    }
    return buttonText.includes(keyword);
  });
}

function getHintArrowColor(rankIndex, arrowColors) {
  if (rankIndex === 0) return arrowColors.alt || "#15781b";
  if (rankIndex <= 2) return arrowColors.shift || "#e68f00";
  if (rankIndex <= 5) return arrowColors.default || "#003088";
  return arrowColors.ctrl || "#882020";
}

function resolveLegalMove(legalMoves, candidateMove) {
  if (!legalMoves || !candidateMove) return null;
  const candidatePromotion = candidateMove.promotion ? candidateMove.promotion.toLowerCase() : "";
  return (
    legalMoves.find(
      (legalMove) =>
        legalMove.from === candidateMove.from &&
        legalMove.to === candidateMove.to &&
        (!candidatePromotion ||
          !legalMove.promotion ||
          legalMove.promotion.toLowerCase() === candidatePromotion)
    ) || null
  );
}

function hasAddedElementMutation(mutationRecords) {
  for (const mutation of mutationRecords) {
    for (const addedNode of mutation.addedNodes) {
      if (addedNode.nodeType === 1) return true;
    }
  }
  return false;
}

function isStandardStartposFen(fen) {
  const trimmedFen = fen.trim();
  return trimmedFen === "startpos" || trimmedFen === STANDARD_STARTPOS_FEN;
}

function formatMoveToUci(moveRecord) {
  if (!moveRecord) return null;
  if (typeof moveRecord === "string") {
    const uciToken = moveRecord.trim().toLowerCase();
    return UCI_MOVE_RE.test(uciToken) ? uciToken : null;
  }
  const fromSquare = moveRecord.from?.trim().toLowerCase() || "";
  const toSquare = moveRecord.to?.trim().toLowerCase() || "";
  if (!SQUARE_RE.test(fromSquare) || !SQUARE_RE.test(toSquare)) return null;
  const trimmedPromotion = moveRecord.promotion?.trim().toLowerCase() || "";
  const promotionPiece = /^[qrbn]$/.test(trimmedPromotion) ? trimmedPromotion : "";
  return `${fromSquare}${toSquare}${promotionPiece}`;
}

function getFenPlyIndex(fen) {
  const trimmedFen = fen.trim();
  if (trimmedFen === "startpos") return 0;
  const fenFields = trimmedFen.split(/\s+/);
  if (fenFields.length < 6) return null;
  const activeColor = fenFields[1];
  const fullMoveNumber = parseInt(fenFields[5], 10);
  if ((activeColor !== "w" && activeColor !== "b") || fullMoveNumber < 1 || Number.isNaN(fullMoveNumber)) {
    return null;
  }
  return (fullMoveNumber - 1) * 2 + (activeColor === "b" ? 1 : 0);
}

function getFenPlyDelta(fromFen, toFen) {
  const fromPly = getFenPlyIndex(fromFen);
  const toPly = getFenPlyIndex(toFen);
  if (fromPly === null || toPly === null) return null;
  return toPly - fromPly;
}

function extractBoardMoveHistory(chessComGame, currentFen) {
  const rawMoves = chessComGame.getHistory?.() ?? chessComGame.getMoves?.();
  if (!Array.isArray(rawMoves)) return null;

  const startingFen =
    chessComGame.getStartingFEN?.() || chessComGame.getInitialFEN?.() || STANDARD_STARTPOS_FEN;

  if (rawMoves.length === 0) {
    return currentFen === startingFen || isStandardStartposFen(currentFen)
      ? { anchorFen: startingFen, uciMoves: [] }
      : null;
  }

  const uciMoves = [];
  for (const moveEntry of rawMoves) {
    const uciMove = formatMoveToUci(moveEntry);
    if (!uciMove) return null;
    uciMoves.push(uciMove);
  }
  const lastEntry = rawMoves[rawMoves.length - 1];
  if (lastEntry?.fen && lastEntry.fen !== currentFen) return null;
  if (getFenPlyDelta(startingFen, currentFen) !== uciMoves.length) return null;
  return { anchorFen: startingFen, uciMoves };
}

function buildUciPositionCommand(anchorFen, uciMoves = []) {
  const basePosition = isStandardStartposFen(anchorFen)
    ? "position startpos"
    : `position fen ${anchorFen.trim()}`;
  return uciMoves.length > 0 ? `${basePosition} moves ${uciMoves.join(" ")}` : basePosition;
}

class CandidateMove {
  constructor(principalVariationLine, searchDepth, centipawns, mateInMoves) {
    this.principalVariation = principalVariationLine.split(" ");
    this.uciMove = this.principalVariation[0];
    this.promotion = this.uciMove.length > 4 ? this.uciMove[4] : null;
    this.from = this.uciMove.slice(0, 2);
    this.to = this.uciMove.slice(2, 4);
    this.centipawns = centipawns;
    this.mateInMoves = mateInMoves;
    this.searchDepth = searchDepth;
  }
}

class GameController {
  static AUTO_QUEUE_SELECTORS = [
    ".game-over-button-primary",
    ".game-over-button-button",
    ".game-over-buttons-playAgain",
    "[data-action='next-game']",
    "[data-testid='next-game']",
    "button.game-over-button",
    ".game-over-modal-container button",
    ".board-modal-container button",
    ".game-over-modal button",
    ".game-over-dialog button",
    ".game-over-buttons-component button",
    ".ui_v5-button-component.ui_v5-button-primary",
    ".cc-button-primary"
  ].join(", ");

  static AUTO_QUEUE_GENERIC_SELECTOR = "button:not([disabled]), [role='button']:not([disabled])";

  static AUTO_QUEUE_EXCLUDED_ANCESTOR_SELECTOR =
    "nav, header, [role='navigation'], #sb, .nav-menu-area";

  static AUTO_QUEUE_KEYWORDS = [
    "play again",
    "new opponent",
    "next game",
    "new game",
    "rematch",
    "new"
  ];

  static HIGHLIGHT_COLORS = Object.freeze({
    Book: "#a88865",
    BestMove: "#9eba5a",
    Excellent: "#96bc4b",
    Good: "#96af8b",
    Inaccuracy: "#f0c15c",
    Mistake: "#e6912c",
    Blunder: "#b33430",
    MissedWin: "#dbac16"
  });

  constructor(extension, chessboardElement) {
    this.extension = extension;
    this.chessboardElement = chessboardElement;
    this.chessComGame = chessboardElement.game;
    this.boardOptions = this.chessComGame.getOptions();
    this.evalBarElement = null;
    this.evalBarWhiteFill = null;
    this.evalScoreAbbreviatedElement = null;
    this.evalBarResizeObserver = null;
    this.evalBarSyncHandler = null;
    this.evalBarAnimationFrameId = null;
    this.lastEvalBarLayoutSignature = "";
    this.activeHintMarkings = [];
    this.lastHintSignature = "";
    this.lastAnalysisMarkings = [];
    this.turnStartTimestampMs = performance.now();
    this.isDestroyed = false;
    this.modeResetTimeoutId = null;
    this.resetGameTimeoutId = null;
    this.autoMoveTimeoutId = null;
    this.autoQueueScanTimeoutId = null;
    this.gameOverRetryIntervalId = null;
    this._lastAutoQueueClickMs = 0;
    const initialMode = getGameModeName(this.chessComGame?.getMode?.());
    this.wasPlaying = initialMode === "playing";
    this.hasFinishedGame = initialMode === "gameOver";
    this.anchorPositionFen = null;
    this.recordedUciMoves = [];
    this.lastObservedFen = null;

    this.chessComGame.on("Move", () => {
      if (this.isDestroyed) return;
      if (getGameModeName(this.chessComGame?.getMode?.()) === "playing") {
        this.wasPlaying = true;
        this.hasFinishedGame = false;
      }
      this.clearAutoMoveTimer();
      this.removeCurrentHintMarkings();
      if (this.chessComGame.getPlayingAs() === this.chessComGame.getTurn()) {
        this.turnStartTimestampMs = performance.now();
      }
      this.updateEnginePosition(false);
    });

    if (getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EvaluationBar)) {
      this.createAnalysisTools();
    }

    this.chessComGame.on("ModeChanged", (modeEvent) => {
      if (this.isDestroyed) return;
      const nextMode = getGameModeName(modeEvent?.data);
      if (nextMode === "playing") {
        this.wasPlaying = true;
        this.hasFinishedGame = false;
        this.lastAutoQueueClickMs = 0;
        this.clearAutoQueueScanTimer();
        this.clearGameOverRetryInterval();
        if (this.modeResetTimeoutId !== null) clearTimeout(this.modeResetTimeoutId);
        this.modeResetTimeoutId = setTimeout(() => {
          this.modeResetTimeoutId = null;
          if (this.isDestroyed) return;
          this.resetGame();
        }, 100);
      } else if (nextMode === "gameOver" || (this.wasPlaying && nextMode)) {
        this.wasPlaying = false;
        this.hasFinishedGame = true;
        this.clearAutoMoveTimer();
        this.extension.engineClient?.stopEvaluation?.();
        this.removeCurrentHintMarkings();
        if (this.triggerAutoQueue()) {
          this.hasFinishedGame = false;
        } else {
          this.handleGameOver();
        }
      }
    });

    for (const eventName of ["RendererSet", "Load"]) {
      this.chessComGame.on(eventName, () => {
        if (this.isDestroyed) return;
        this.resetGame();
      });
    }

    this.chessComGame.on("ResetGame", () => {
      if (this.isDestroyed) return;
      const isPlaying = getGameModeName(this.chessComGame?.getMode?.()) === "playing";
      this.wasPlaying = isPlaying;
      if (isPlaying) this.hasFinishedGame = false;
      if (this.resetGameTimeoutId !== null) clearTimeout(this.resetGameTimeoutId);
      this.resetGameTimeoutId = setTimeout(() => {
        this.resetGameTimeoutId = null;
        if (this.isDestroyed) return;
        this.updateEnginePosition(true);
        this.refreshEvaluationBar();
      }, 50);
    });

    this.chessComGame.on("UpdateOptions", (optionsEvent) => {
      if (this.isDestroyed) return;
      this.boardOptions = this.chessComGame.getOptions();
      if (optionsEvent?.data?.flipped !== undefined && this.evalBarElement) {
        this.evalBarElement.classList.toggle(
          "bettermint-evalbar-flipped",
          Boolean(this.boardOptions.flipped)
        );
      }
      this.setupAutoQueueObserver();
    });

    this.setupAutoQueueObserver();
    this.syncPositionHistory(true);
  }

  get lastAutoQueueClickMs() {
    return this.extension ? this.extension.lastAutoQueueClickMs || 0 : this._lastAutoQueueClickMs || 0;
  }

  set lastAutoQueueClickMs(timestampMs) {
    if (this.extension) {
      this.extension.lastAutoQueueClickMs = timestampMs;
    } else {
      this._lastAutoQueueClickMs = timestampMs;
    }
  }

  clearResetTimers() {
    if (this.modeResetTimeoutId !== null) {
      clearTimeout(this.modeResetTimeoutId);
      this.modeResetTimeoutId = null;
    }
    if (this.resetGameTimeoutId !== null) {
      clearTimeout(this.resetGameTimeoutId);
      this.resetGameTimeoutId = null;
    }
  }

  clearAutoMoveTimer() {
    if (this.autoMoveTimeoutId !== null) {
      clearTimeout(this.autoMoveTimeoutId);
      this.autoMoveTimeoutId = null;
    }
  }

  clearAutoQueueScanTimer() {
    if (this.autoQueueScanTimeoutId !== null) {
      clearTimeout(this.autoQueueScanTimeoutId);
      this.autoQueueScanTimeoutId = null;
    }
  }

  clearGameOverRetryInterval() {
    if (this.gameOverRetryIntervalId !== null) {
      clearInterval(this.gameOverRetryIntervalId);
      this.gameOverRetryIntervalId = null;
    }
  }

  dispatchSimulatedClick(targetElement) {
    const boundingRect = targetElement.getBoundingClientRect();
    const pointerEventOptions = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: boundingRect.left + boundingRect.width / 2,
      clientY: boundingRect.top + boundingRect.height / 2
    };
    targetElement.dispatchEvent(new PointerEvent("pointerdown", pointerEventOptions));
    targetElement.dispatchEvent(new MouseEvent("mousedown", pointerEventOptions));
    targetElement.dispatchEvent(new PointerEvent("pointerup", pointerEventOptions));
    targetElement.dispatchEvent(new MouseEvent("mouseup", pointerEventOptions));
    targetElement.click();
  }

  findAndClickQueueButton(buttonSelector, labelPredicate, nowMs) {
    const candidateButtons = document.querySelectorAll(buttonSelector);
    for (const candidateButton of candidateButtons) {
      if (candidateButton.disabled) continue;
      if (candidateButton.closest?.(GameController.AUTO_QUEUE_EXCLUDED_ANCESTOR_SELECTOR)) continue;
      const buttonText = candidateButton.textContent.replace(/\s+/g, " ").trim().toLowerCase();
      if (!buttonText || buttonText.length > AUTO_QUEUE_MAX_LABEL_LENGTH || !labelPredicate(buttonText)) {
        continue;
      }
      if (candidateButton.offsetWidth > 0 && candidateButton.offsetHeight > 0) {
        this.lastAutoQueueClickMs = nowMs;
        this.dispatchSimulatedClick(candidateButton);
        return true;
      }
    }
    return false;
  }

  triggerAutoQueue() {
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.AutoQueue)) return false;
    if (getGameModeName(this.chessComGame?.getMode?.()) === "playing") return false;
    const nowMs = Date.now();
    if (this.lastAutoQueueClickMs && nowMs - this.lastAutoQueueClickMs < AUTO_QUEUE_COOLDOWN_MS) {
      return false;
    }

    if (getExtensionOption(this.extension, EXTENSION_OPTION_KEY.RematchFirst)) {
      const isRematchButton = (buttonText) => buttonText.includes("rematch");
      if (
        this.findAndClickQueueButton(GameController.AUTO_QUEUE_SELECTORS, isRematchButton, nowMs) ||
        this.findAndClickQueueButton(GameController.AUTO_QUEUE_GENERIC_SELECTOR, isRematchButton, nowMs)
      ) {
        return true;
      }
    }

    const isComputerPage = isComputerPlayPage();
    const matchesPrimaryKeyword = isComputerPage
      ? matchesComputerQueueKeyword
      : (buttonText) => matchesQueueKeyword(buttonText, false);
    const matchesGenericKeyword = isComputerPage
      ? matchesComputerQueueKeyword
      : (buttonText) => matchesQueueKeyword(buttonText, true);

    return (
      this.findAndClickQueueButton(GameController.AUTO_QUEUE_SELECTORS, matchesPrimaryKeyword, nowMs) ||
      this.findAndClickQueueButton(
        GameController.AUTO_QUEUE_GENERIC_SELECTOR,
        matchesGenericKeyword,
        nowMs
      )
    );
  }

  setupAutoQueueObserver() {
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.AutoQueue)) {
      this.clearAutoQueueScanTimer();
      this.clearGameOverRetryInterval();
      if (this.autoQueueMutationObserver) {
        this.autoQueueMutationObserver.disconnect();
        this.autoQueueMutationObserver = null;
      }
      return;
    }

    if (this.autoQueueMutationObserver) return;
    const observeRoot =
      typeof document !== "undefined" ? document.body || document.documentElement : null;
    if (!observeRoot) return;

    this.autoQueueMutationObserver = new MutationObserver((mutationRecords) => {
      if (!hasAddedElementMutation(mutationRecords)) return;
      if (this.autoQueueScanTimeoutId !== null) return;
      this.autoQueueScanTimeoutId = setTimeout(() => {
        this.autoQueueScanTimeoutId = null;
        const currentMode = getGameModeName(this.chessComGame?.getMode?.());
        if (this.isDestroyed || currentMode === "playing") return;
        const exitedPlaying = this.wasPlaying;
        this.wasPlaying = false;
        if (exitedPlaying || currentMode === "gameOver") {
          this.hasFinishedGame = true;
        }
        if (!this.hasFinishedGame) return;
        if (this.triggerAutoQueue()) {
          this.hasFinishedGame = false;
        } else if (exitedPlaying) {
          this.handleGameOver();
        }
      }, AUTO_QUEUE_SCAN_DELAY_MS);
    });

    this.autoQueueMutationObserver.observe(observeRoot, { childList: true, subtree: true });
    if (this.hasFinishedGame || getGameModeName(this.chessComGame?.getMode?.()) === "gameOver") {
      this.hasFinishedGame = true;
      if (this.triggerAutoQueue()) {
        this.hasFinishedGame = false;
      }
    }
  }

  handleGameOver() {
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.AutoQueue)) return;
    this.setupAutoQueueObserver();
    this.clearGameOverRetryInterval();
    let attemptCount = 0;
    this.gameOverRetryIntervalId = setInterval(() => {
      if (this.isDestroyed || getGameModeName(this.chessComGame?.getMode?.()) === "playing") {
        this.clearGameOverRetryInterval();
        return;
      }
      attemptCount++;
      if (this.triggerAutoQueue()) {
        this.hasFinishedGame = false;
        this.clearGameOverRetryInterval();
      } else if (attemptCount > AUTO_QUEUE_MAX_ATTEMPTS) {
        this.clearGameOverRetryInterval();
      }
    }, AUTO_QUEUE_RETRY_MS);
  }

  removeLastAnalysisMarkings() {
    if (this.lastAnalysisMarkings.length > 0) {
      this.lastAnalysisMarkings.forEach((markingKey) => {
        this.chessComGame.markings.removeOne(markingKey);
      });
      this.lastAnalysisMarkings = [];
    }
    const lastPlayedMove = this.chessComGame.getLastMove();
    if (lastPlayedMove) {
      this.chessComGame.markings.removeOne(`effect|${lastPlayedMove.to}`);
      this.chessComGame.markings.removeOne(`highlight|${lastPlayedMove.to}`);
    }
  }

  showMoveAnalysis(targetSquare, moveQuality) {
    this.removeLastAnalysisMarkings();
    if (!targetSquare || !moveQuality) return;
    const highlightColor = GameController.HIGHLIGHT_COLORS[moveQuality];
    if (highlightColor) {
      this.chessComGame.markings.addOne({
        data: {
          opacity: 0.5,
          color: highlightColor,
          square: targetSquare
        },
        node: true,
        persistent: true,
        type: "highlight"
      });
      this.lastAnalysisMarkings.push(`highlight|${targetSquare}`);
    }
    this.chessComGame.markings.addOne({
      data: {
        square: targetSquare,
        type: moveQuality
      },
      node: true,
      persistent: true,
      type: "effect"
    });
    this.lastAnalysisMarkings.push(`effect|${targetSquare}`);
  }

  removeEvaluationBar() {
    if (this.evalBarAnimationFrameId !== null) {
      cancelAnimationFrame(this.evalBarAnimationFrameId);
      this.evalBarAnimationFrameId = null;
    }
    if (this.evalBarResizeObserver) {
      this.evalBarResizeObserver.disconnect();
      this.evalBarResizeObserver = null;
    }
    if (this.evalBarSyncHandler) {
      window.removeEventListener("scroll", this.evalBarSyncHandler, true);
      window.removeEventListener("resize", this.evalBarSyncHandler);
      this.evalBarSyncHandler = null;
    }
    if (this.evalBarElement) {
      this.evalBarElement.remove();
      this.evalBarElement = null;
    }
    this.evalBarWhiteFill = null;
    this.evalScoreAbbreviatedElement = null;
    this.lastEvalBarLayoutSignature = "";
  }

  applyExtensionOptions() {
    if (
      getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EvaluationBar) &&
      (!this.evalBarElement || !this.evalBarElement.isConnected)
    ) {
      this.removeEvaluationBar();
      this.createAnalysisTools();
    } else if (
      !getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EvaluationBar) &&
      this.evalBarElement
    ) {
      this.removeEvaluationBar();
    }

    this.setupAutoQueueObserver();
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.ShowHints)) {
      this.removeCurrentHintMarkings();
    }
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.MoveAnalysis)) {
      this.removeLastAnalysisMarkings();
    }
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.LegitAutoMove)) {
      this.clearAutoMoveTimer();
    }
  }

  destroy() {
    this.isDestroyed = true;
    this.clearResetTimers();
    this.removeEvaluationBar();
    this.removeCurrentHintMarkings();
    this.removeLastAnalysisMarkings();
    this.clearAutoMoveTimer();
    this.clearAutoQueueScanTimer();
    this.clearGameOverRetryInterval();
    if (this.autoQueueMutationObserver) {
      this.autoQueueMutationObserver.disconnect();
      this.autoQueueMutationObserver = null;
    }
  }

  updateEvaluationFromMove(candidateMove) {
    if (!candidateMove || (candidateMove.mateInMoves === null && candidateMove.centipawns === null)) {
      return;
    }
    let orientedScore =
      candidateMove.mateInMoves !== null ? candidateMove.mateInMoves : candidateMove.centipawns;
    if (this.chessComGame.getTurn() === CHESSCOM_BLACK_TURN) orientedScore *= -1;
    this.setEvaluationDisplay(orientedScore, candidateMove.mateInMoves !== null);
  }

  syncEvalBarPosition() {
    if (!this.evalBarElement) return;
    if (!this.chessboardElement.isConnected) {
      if (this.lastEvalBarLayoutSignature !== "none") {
        this.evalBarElement.style.display = "none";
        this.lastEvalBarLayoutSignature = "none";
      }
      return;
    }
    const boardRect = measureChessboardRect(this.chessboardElement);
    if (
      boardRect.width < 50 ||
      boardRect.height < 50 ||
      boardRect.bottom <= 0 ||
      boardRect.top >= window.innerHeight
    ) {
      if (this.lastEvalBarLayoutSignature !== "none") {
        this.evalBarElement.style.display = "none";
        this.lastEvalBarLayoutSignature = "none";
      }
      return;
    }
    const offsetPx = getEvalBarOffsetPx(window.innerWidth);
    const topPx = Math.round(boardRect.top);
    const heightPx = Math.round(boardRect.height);
    const leftPx = Math.max(4, Math.round(boardRect.left - offsetPx));
    const nextLayoutSignature = `${topPx}:${heightPx}:${leftPx}:${offsetPx}`;
    if (nextLayoutSignature === this.lastEvalBarLayoutSignature) return;
    this.lastEvalBarLayoutSignature = nextLayoutSignature;

    this.evalBarElement.style.display = "block";
    this.evalBarElement.style.top = `${topPx}px`;
    this.evalBarElement.style.height = `${heightPx}px`;
    this.evalBarElement.style.left = `${leftPx}px`;
  }

  scheduleEvalBarSync() {
    if (this.evalBarAnimationFrameId !== null) return;
    this.evalBarAnimationFrameId = requestAnimationFrame(() => {
      this.evalBarAnimationFrameId = null;
      this.syncEvalBarPosition();
    });
  }

  createAnalysisTools() {
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EvaluationBar) || this.evalBarElement) {
      return;
    }

    const evalBarElement = document.createElement("div");
    evalBarElement.classList.add("bettermint-evalbar");

    const scoreAbbreviatedElement = document.createElement("span");
    scoreAbbreviatedElement.classList.add(
      "bettermint-evalbar-scoreAbbreviated",
      "bettermint-evalbar-dark"
    );
    scoreAbbreviatedElement.textContent = "0.0";

    const fillContainerElement = document.createElement("div");
    fillContainerElement.classList.add("bettermint-evalbar-fill");

    const whiteFillElement = document.createElement("div");
    whiteFillElement.classList.add("bettermint-evalbar-white");
    whiteFillElement.style.transform = "translate3d(0px, 50%, 0px)";

    fillContainerElement.appendChild(whiteFillElement);
    evalBarElement.appendChild(scoreAbbreviatedElement);
    evalBarElement.appendChild(fillContainerElement);
    document.body.appendChild(evalBarElement);

    this.evalBarElement = evalBarElement;
    this.evalBarWhiteFill = whiteFillElement;
    this.evalScoreAbbreviatedElement = scoreAbbreviatedElement;
    this.lastEvalBarLayoutSignature = "";

    const scheduleSyncPosition = () => this.scheduleEvalBarSync();
    this.syncEvalBarPosition();
    if (typeof ResizeObserver !== "undefined") {
      this.evalBarResizeObserver = new ResizeObserver(scheduleSyncPosition);
      this.evalBarResizeObserver.observe(this.chessboardElement);
      if (this.chessboardElement.parentElement) {
        this.evalBarResizeObserver.observe(this.chessboardElement.parentElement);
      }
      this.evalBarResizeObserver.observe(document.body);
    }
    this.evalBarSyncHandler = scheduleSyncPosition;
    window.addEventListener("scroll", scheduleSyncPosition, { passive: true, capture: true });
    window.addEventListener("resize", scheduleSyncPosition, { passive: true });

    if (this.boardOptions.flipped) {
      this.evalBarElement.classList.add("bettermint-evalbar-flipped");
    }
    if (this.extension?.engineClient?.candidateMoves.length > 0) {
      this.updateEvaluationFromMove(this.extension.engineClient.candidateMoves[0]);
    }
  }

  refreshEvaluationBar() {
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EvaluationBar)) return;
    if (this.evalBarElement?.isConnected) {
      this.evalBarElement.classList.toggle(
        "bettermint-evalbar-flipped",
        Boolean(this.boardOptions.flipped)
      );
      this.setEvaluationDisplay(0, false);
      this.evalBarSyncHandler();
    } else {
      this.removeEvaluationBar();
      this.createAnalysisTools();
    }
  }

  syncPositionHistory(isNewGame = false) {
    const currentFen = this.chessComGame.getFEN();
    if (!currentFen) return { fen: null, positionCommand: null };

    const boardHistory = extractBoardMoveHistory(this.chessComGame, currentFen);
    if (boardHistory) {
      this.anchorPositionFen = boardHistory.anchorFen;
      this.recordedUciMoves = boardHistory.uciMoves;
      this.lastObservedFen = currentFen;
    } else if (isNewGame || this.anchorPositionFen === null || currentFen !== this.lastObservedFen) {
      const plyDelta =
        !isNewGame && this.anchorPositionFen !== null && this.lastObservedFen !== null
          ? getFenPlyDelta(this.lastObservedFen, currentFen)
          : null;
      const lastPlayedUciMove = plyDelta === 1 ? formatMoveToUci(this.chessComGame.getLastMove()) : null;
      if (lastPlayedUciMove) {
        this.recordedUciMoves.push(lastPlayedUciMove);
        this.lastObservedFen = currentFen;
      } else {
        this.anchorPositionFen = currentFen;
        this.recordedUciMoves = [];
        this.lastObservedFen = currentFen;
      }
    }

    return {
      fen: currentFen,
      positionCommand: buildUciPositionCommand(this.anchorPositionFen, this.recordedUciMoves)
    };
  }

  updateEnginePosition(isNewGame) {
    if (this.isDestroyed) return;
    const positionState = this.syncPositionHistory(Boolean(isNewGame));
    if (!this.extension?.engineClient) return;
    this.extension.engineClient.updatePosition(positionState, isNewGame);
  }

  resetGame() {
    const isPlaying = getGameModeName(this.chessComGame?.getMode?.()) === "playing";
    if (isPlaying) {
      this.lastAutoQueueClickMs = 0;
      this.hasFinishedGame = false;
    }
    this.wasPlaying = isPlaying;
    this.clearResetTimers();
    this.clearAutoMoveTimer();
    this.clearAutoQueueScanTimer();
    this.clearGameOverRetryInterval();
    this.removeCurrentHintMarkings();
    this.removeLastAnalysisMarkings();
    this.boardOptions = this.chessComGame.getOptions();
    if (this.chessComGame.getPlayingAs() === this.chessComGame.getTurn()) {
      this.turnStartTimestampMs = performance.now();
    }
    this.updateEnginePosition(true);
    this.refreshEvaluationBar();
  }

  removeCurrentHintMarkings() {
    this.lastHintSignature = "";
    this.activeHintMarkings.forEach((marking) => {
      const targetKey = marking.data.square ?? `${marking.data.from}${marking.data.to}`;
      const markingId = `${marking.type}|${targetKey}`;
      if (marking.type === "effect" && this.lastAnalysisMarkings.includes(markingId)) {
        return;
      }
      this.chessComGame.markings.removeOne(markingId);
    });
    this.activeHintMarkings = [];
  }

  updateHintMarkings(candidateMoves) {
    const legalMoves = this.chessComGame.getLegalMoves();
    if (legalMoves.length === 0) {
      this.removeCurrentHintMarkings();
      return;
    }

    const arrowColors = this.boardOptions.arrowColors || {};
    const seenMateEffectSquares = new Set();
    const nextMarkings = [];
    let hintSignature = "";

    candidateMoves.forEach((candidateMove, rankIndex) => {
      const resolvedMove = resolveLegalMove(legalMoves, candidateMove);
      const fromSquare = resolvedMove ? resolvedMove.from : candidateMove.from;
      const toSquare = resolvedMove ? resolvedMove.to : candidateMove.to;
      if (!SQUARE_RE.test(fromSquare) || !SQUARE_RE.test(toSquare) || fromSquare === toSquare) {
        return;
      }

      const arrowColor = getHintArrowColor(rankIndex, arrowColors);
      hintSignature += `${fromSquare}${toSquare}${arrowColor};`;
      nextMarkings.push({
        data: {
          from: fromSquare,
          color: arrowColor,
          opacity: 0.8,
          to: toSquare
        },
        node: true,
        persistent: true,
        type: "arrow"
      });

      if (
        candidateMove.mateInMoves !== null &&
        !seenMateEffectSquares.has(toSquare) &&
        !this.lastAnalysisMarkings.includes(`effect|${toSquare}`)
      ) {
        seenMateEffectSquares.add(toSquare);
        hintSignature += `E:${toSquare}:${candidateMove.mateInMoves < 0 ? 0 : 1};`;
        nextMarkings.push({
          data: {
            square: toSquare,
            type: candidateMove.mateInMoves < 0 ? "ResignWhite" : "WinnerWhite"
          },
          node: true,
          persistent: true,
          type: "effect"
        });
      }
    });

    if (hintSignature !== this.lastHintSignature) {
      this.removeCurrentHintMarkings();
      this.lastHintSignature = hintSignature;
      this.activeHintMarkings = nextMarkings.reverse();
      if (this.activeHintMarkings.length > 0) {
        this.chessComGame.markings.addMany(this.activeHintMarkings);
      }
    }
  }

  renderMoveHints(candidateMoves) {
    const bestCandidateMove = candidateMoves[0];
    if (!bestCandidateMove) return;

    if (getExtensionOption(this.extension, EXTENSION_OPTION_KEY.ShowHints)) {
      this.updateHintMarkings(candidateMoves);
    }

    if (getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EvaluationBar)) {
      this.updateEvaluationFromMove(bestCandidateMove);
    }
  }

  setEvaluationDisplay(scoreValue, isMateScore) {
    if (!this.evalBarElement) return;
    const { percentage, abbreviated, isDark } = formatEvaluationDisplay(scoreValue, isMateScore);
    this.evalBarWhiteFill.style.transform = `translate3d(0px, ${percentage}%, 0px)`;
    this.evalScoreAbbreviatedElement.textContent = abbreviated;
    this.evalScoreAbbreviatedElement.classList.toggle("bettermint-evalbar-dark", isDark);
    this.evalScoreAbbreviatedElement.classList.toggle("bettermint-evalbar-light", !isDark);
  }
}

class UciEngineClient {
  static NON_PLAYING_MODES = new Set(["gameOver", "analysis", "review"]);

  static EXPECTED_POINTS_LOSS_THRESHOLDS = Object.freeze([
    [0, "BestMove"],
    [0.02, "Excellent"],
    [0.05, "Good"],
    [0.10, "Inaccuracy"],
    [0.20, "Mistake"]
  ]);

  static INFO_DEPTH_RE = /\bdepth (\d+)/;
  static INFO_SCORE_RE = /\bscore (cp|mate) (-?\d+)/;
  static INFO_PV_RE = /\bpv ([a-h][1-8][a-h][1-8][qrbn]?(?: [a-h][1-8][a-h][1-8][qrbn]?)*)/;
  static BESTMOVE_RE = /^bestmove\s+([a-h][1-8][a-h][1-8][qrbn]?|\(none\)|0000)/i;

  static evalToExpectedPoints(candidateMove) {
    if (!candidateMove) return null;
    if (candidateMove.mateInMoves !== null) return candidateMove.mateInMoves > 0 ? 1 : 0;
    if (candidateMove.centipawns !== null) {
      return centipawnsToWinProbability(candidateMove.centipawns);
    }
    return null;
  }

  static compareCandidateMoves(firstMove, secondMove) {
    if (firstMove.mateInMoves !== null && secondMove.mateInMoves === null) {
      return firstMove.mateInMoves < 0 ? 1 : -1;
    }
    if (firstMove.mateInMoves === null && secondMove.mateInMoves !== null) {
      return secondMove.mateInMoves > 0 ? 1 : -1;
    }
    if (firstMove.mateInMoves === null && secondMove.mateInMoves === null) {
      if (firstMove.searchDepth === secondMove.searchDepth) {
        return (secondMove.centipawns ?? -Infinity) - (firstMove.centipawns ?? -Infinity);
      }
      return secondMove.searchDepth - firstMove.searchDepth;
    }
    if (
      (firstMove.mateInMoves < 0 && secondMove.mateInMoves < 0) ||
      (firstMove.mateInMoves > 0 && secondMove.mateInMoves > 0)
    ) {
      if (firstMove.mateInMoves !== secondMove.mateInMoves) {
        return firstMove.mateInMoves - secondMove.mateInMoves;
      }
      return firstMove.mateInMoves > 0
        ? firstMove.principalVariation.length - secondMove.principalVariation.length
        : secondMove.principalVariation.length - firstMove.principalVariation.length;
    }
    return firstMove.mateInMoves < secondMove.mateInMoves ? 1 : -1;
  }

  static parseUciOptionLine(uciLine) {
    const headerMatch = uciLine.match(/^option name (.+?) type (\S+)(?:\s+(.*))?$/);
    if (!headerMatch) return null;
    const optionName = headerMatch[1].trim();
    const optionType = headerMatch[2];
    const attributes = (headerMatch[3] || "").trim();
    if (!optionName) return null;
    if (optionType === "button") {
      return { name: optionName, type: optionType, hasDefault: false, default: null };
    }
    const defaultMatch =
      optionType === "string"
        ? attributes.match(/^default(?:\s+(.*))?$/)
        : attributes.match(/(?:^|\s)default(?:\s+(.*?))?(?=\s+(?:min|max|var)\b|$)/);
    if (!defaultMatch) {
      return { name: optionName, type: optionType, hasDefault: false, default: null };
    }
    const rawDefault = (defaultMatch[1] || "").trim();
    return {
      name: optionName,
      type: optionType,
      hasDefault: true,
      default: optionType === "string" && rawDefault === "<empty>" ? "" : rawDefault
    };
  }

  constructor(extension) {
    this.extension = extension;
    this.stopFallbackTimeoutId = null;
    this.candidateMoves = [];
    this.previousPositionCandidateMoves = [];
    this.currentPositionFen = null;
    this.lastAutoMovedFen = null;
    this.currentEngineUrl = getExtensionOption(extension, EXTENSION_OPTION_KEY.EngineWebSocketUrl);
    this.targetEngineUrl = this.currentEngineUrl;
    this.isSwitchingEngine = false;
    this.supportedUciOptions = new Map();
    this.uciOptionOverrides = Object.assign(
      {},
      extension?.extensionOptions?.customEngineOptions
    );
    this.initialReconnectDelayMs = 500;
    this.maxReconnectDelayMs = 30000;
    this.reconnectAttempts = 0;
    this.reconnectTimerId = null;
    this.fatalErrorMessage = null;
    this.resetSessionState();

    if (typeof window !== "undefined") {
      window.addEventListener("focus", () => this.reconnectNow());
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          this.reconnectNow();
        }
      });
    }

    this.initializeWebSocket(this.currentEngineUrl);
  }

  resetSessionState({ clearCallbacks = true } = {}) {
    this.isEngineLoaded = false;
    this.isEngineReady = false;
    this.pendingReadyCount = 0;
    this.hasSentIsReady = false;
    this.supportedUciOptions.clear();
    this.appliedUciOptions = {};
    this.isEvaluating = false;
    this.hasRequestedStop = false;
    this.staleBestMovesToIgnore = 0;
    this.currentPositionBookMoves = new Set();
    this.previousPositionBookMoves = new Set();
    this.hasCurrentPositionBookHit = false;
    if (clearCallbacks) {
      this.pendingPositionUpdate = null;
      this.readyCallbacks = [];
      this.stopCompletionCallbacks = [];
      if (this.stopFallbackTimeoutId !== null) {
        clearTimeout(this.stopFallbackTimeoutId);
        this.stopFallbackTimeoutId = null;
      }
    }
  }

  initializeWebSocket(engineUrl) {
    const trimmedUrl = typeof engineUrl === "string" ? engineUrl.trim() : "";
    if (!WEBSOCKET_URL_RE.test(trimmedUrl)) {
      if (trimmedUrl) {
        console.error("[BetterMint] Failed to initialize WebSocket: Invalid WebSocket URL:", trimmedUrl);
      }
      return;
    }
    try {
      this.websocket = new WebSocket(trimmedUrl);
    } catch (socketError) {
      console.error("[BetterMint] Failed to initialize WebSocket:", socketError);
      this.handleDisconnect();
      return;
    }

    const activeSocket = this.websocket;
    activeSocket.addEventListener("open", () => {
      if (this.websocket !== activeSocket) return;
      this.resetSessionState({ clearCallbacks: false });
      this.sendUciCommand("uci");
      this.onReady(() => {
        this.markEngineUnready();
        this.sendUciCommand("ucinewgame");
        this.onReady(() => {
          const gameController = this.extension?.gameController;
          if (gameController && getGameModeName(gameController.chessComGame?.getMode?.()) !== "gameOver") {
            gameController.updateEnginePosition(false);
          }
        });
      });
    });

    activeSocket.addEventListener("message", (messageEvent) => {
      if (this.websocket !== activeSocket) return;
      this.processEngineMessage(messageEvent.data);
    });

    activeSocket.addEventListener("close", () => {
      if (this.websocket !== activeSocket || this.isSwitchingEngine) return;
      if (this.reconnectAttempts === 0) {
        console.error("[BetterMint] WebSocket connection closed.");
      }
      this.handleDisconnect();
    });

    activeSocket.addEventListener("error", (socketError) => {
      if (this.websocket !== activeSocket) return;
      if (this.reconnectAttempts === 0) {
        console.error("[BetterMint] WebSocket error:", socketError);
      }
    });
  }

  switchEngine(nextEngineUrl) {
    if (!nextEngineUrl || nextEngineUrl === this.targetEngineUrl) return;
    this.targetEngineUrl = nextEngineUrl;
    this.isSwitchingEngine = true;
    if (this.reconnectTimerId !== null) {
      clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
    this.reconnectAttempts = 0;
    this.stopEvaluation(() => {
      if (this.targetEngineUrl !== nextEngineUrl) return;
      if (this.websocket) {
        const previousSocket = this.websocket;
        this.websocket = null;
        previousSocket.close();
      }
      this.currentEngineUrl = nextEngineUrl;
      this.fatalErrorMessage = null;
      this.isSwitchingEngine = false;
      this.resetSessionState();
      this.initializeWebSocket(nextEngineUrl);
    });
  }

  sendUciCommand(uciCommand) {
    const sanitizedCommand = uciCommand.replace(/[\r\n]+/g, " ").trim();
    if (!sanitizedCommand) return;
    if (this.isWebSocketOpen()) {
      this.websocket.send(sanitizedCommand);
    } else {
      console.warn("[BetterMint] Attempted to send command while WebSocket is not open.");
    }
  }

  isWebSocketOpen() {
    return Boolean(this.websocket && this.websocket.readyState === WebSocket.OPEN);
  }

  buildGoCommand() {
    const commandParts = ["go"];
    const depth = getNonNegativeIntOption(
      this.extension,
      EXTENSION_OPTION_KEY.Depth,
      DEFAULT_SEARCH_DEPTH
    );
    const movetimeMs = getNonNegativeIntOption(this.extension, EXTENSION_OPTION_KEY.GoMovetime, 0);
    const nodeLimit = getNonNegativeIntOption(this.extension, EXTENSION_OPTION_KEY.GoNodes, 0);

    if (depth > 0) commandParts.push("depth", String(depth));
    if (movetimeMs > 0) commandParts.push("movetime", String(movetimeMs));
    if (nodeLimit > 0) commandParts.push("nodes", String(nodeLimit));
    if (commandParts.length === 1) commandParts.push("depth", "1");
    return commandParts.join(" ");
  }

  startSearch() {
    this.onReady(() => {
      this.stopEvaluation(() => {
        if (this.isEvaluating) return;
        this.isEvaluating = true;
        this.sendUciCommand(this.buildGoCommand());
      });
    });
  }

  handleDisconnect() {
    this.resetSessionState();
    this.attemptReconnect();
  }

  reconnectNow() {
    if (this.isSwitchingEngine || this.isWebSocketOpen()) return;
    if (this.websocket && this.websocket.readyState === WebSocket.CONNECTING) return;
    if (this.reconnectTimerId !== null) {
      clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
    this.reconnectAttempts = 0;
    this.fatalErrorMessage = null;
    this.initializeWebSocket(
      this.targetEngineUrl ||
        this.currentEngineUrl ||
        getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EngineWebSocketUrl)
    );
  }

  attemptReconnect() {
    if (this.isSwitchingEngine || this.reconnectTimerId !== null || this.fatalErrorMessage) {
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    this.reconnectAttempts++;
    const reconnectDelayMs = Math.min(
      this.initialReconnectDelayMs * Math.pow(2, this.reconnectAttempts - 1),
      this.maxReconnectDelayMs
    );
    if (this.reconnectAttempts === 1) {
      console.log(`[BetterMint] Attempting to reconnect in ${reconnectDelayMs / 1000} seconds...`);
    }
    this.reconnectTimerId = setTimeout(() => {
      this.reconnectTimerId = null;
      if (!this.isSwitchingEngine && !this.fatalErrorMessage) {
        this.initializeWebSocket(
          this.targetEngineUrl ||
            this.currentEngineUrl ||
            getExtensionOption(this.extension, EXTENSION_OPTION_KEY.EngineWebSocketUrl)
        );
      }
    }, reconnectDelayMs);
  }

  markEngineUnready() {
    this.isEngineReady = false;
    this.hasSentIsReady = false;
  }

  sendIsReady() {
    if (!this.isEngineLoaded || !this.isWebSocketOpen() || this.hasSentIsReady) return;
    this.hasSentIsReady = true;
    this.pendingReadyCount++;
    this.sendUciCommand("isready");
  }

  onReady(callback) {
    if (this.isEngineReady) {
      callback();
    } else {
      this.readyCallbacks.push(callback);
      this.sendIsReady();
    }
  }

  stopEvaluation(callback) {
    if (!this.isEvaluating) {
      if (callback) callback();
      return;
    }
    if (callback) {
      this.stopCompletionCallbacks.push(callback);
    }
    if (!this.hasRequestedStop) {
      this.hasRequestedStop = true;
      this.sendUciCommand("stop");
      this.stopFallbackTimeoutId = setTimeout(() => {
        this.stopFallbackTimeoutId = null;
        if (this.hasRequestedStop) {
          this.staleBestMovesToIgnore++;
          this.hasRequestedStop = false;
          this.isEvaluating = false;
          const pendingCallbacks = this.stopCompletionCallbacks;
          this.stopCompletionCallbacks = [];
          pendingCallbacks.forEach((completionCallback) => completionCallback());
        }
      }, ENGINE_STOP_TIMEOUT_MS);
    }
  }

  calculateAutoMoveDelayMs(bestCandidateMove) {
    if (!getExtensionOption(this.extension, EXTENSION_OPTION_KEY.HumanLikeMoves)) {
      return 0;
    }
    const movePaceSeconds = getPositiveFloatOption(this.extension, EXTENSION_OPTION_KEY.MovePace, 12.5);
    const physicalFloorMs = getPositiveFloatOption(
      this.extension,
      EXTENSION_OPTION_KEY.PhysicalFloor,
      600
    );
    const timingSpread = getPositiveFloatOption(this.extension, EXTENSION_OPTION_KEY.TimingSpread, 0.80);

    let medianThinkMs = movePaceSeconds * 1000;

    const chessComGame = this.extension.gameController.chessComGame;
    const legalMoves = chessComGame.getLegalMoves();
    const lastPlayedMove = chessComGame.getLastMove();

    const reflexMultiplier = getPositiveFloatOption(
      this.extension,
      EXTENSION_OPTION_KEY.ReflexMultiplier,
      0.25
    );
    const isForcedMove = legalMoves.length === 1;
    const isRecapture = Boolean(lastPlayedMove && bestCandidateMove.to === lastPlayedMove.to);

    if (reflexMultiplier < 1 && (isForcedMove || isRecapture)) {
      medianThinkMs *= reflexMultiplier;
    } else {
      const openingMoveThreshold = getNonNegativeIntOption(
        this.extension,
        EXTENSION_OPTION_KEY.OpeningMovesThreshold,
        10
      );
      const openingMultiplier = getPositiveFloatOption(
        this.extension,
        EXTENSION_OPTION_KEY.OpeningMultiplier,
        0.40
      );
      if (openingMoveThreshold > 0 && openingMultiplier < 1) {
        const fullMoveNumber = parseInt(chessComGame.getFEN().split(" ")[5], 10) || 1;
        if (fullMoveNumber <= openingMoveThreshold) {
          medianThinkMs *= openingMultiplier;
        }
      }
    }

    const clockThresholdSeconds = getNonNegativeIntOption(
      this.extension,
      EXTENSION_OPTION_KEY.ClockThreshold,
      180
    );
    if (clockThresholdSeconds > 0) {
      const remainingClockSeconds = getRemainingPlayerTimeSeconds();
      if (remainingClockSeconds !== null && remainingClockSeconds < clockThresholdSeconds) {
        medianThinkMs *= Math.max(0, remainingClockSeconds / clockThresholdSeconds);
      }
    }

    const uniformSampleOne = Math.max(1e-7, Math.random());
    const uniformSampleTwo = Math.random();
    const standardNormalSample =
      Math.sqrt(-2.0 * Math.log(uniformSampleOne)) * Math.cos(2.0 * Math.PI * uniformSampleTwo);
    const logMedianDelayMs = Math.log(Math.max(50, medianThinkMs - physicalFloorMs));
    return Math.round(physicalFloorMs + Math.exp(logMedianDelayMs + timingSpread * standardNormalSample));
  }

  updatePosition(positionState, isNewGame = true) {
    if (this.isSwitchingEngine) return;
    if (!this.isWebSocketOpen() || !this.isEngineLoaded) {
      this.reconnectNow();
      return;
    }
    const hadPendingPosition = this.pendingPositionUpdate !== null;
    this.pendingPositionUpdate = {
      fen: positionState.fen,
      positionCommand: positionState.positionCommand,
      isNewGame: hadPendingPosition
        ? this.pendingPositionUpdate.isNewGame || isNewGame
        : isNewGame
    };
    if (hadPendingPosition) return;

    this.onReady(() => {
      if (this.isSwitchingEngine) return;
      this.stopEvaluation(() => {
        if (this.isSwitchingEngine) return;
        const queuedPosition = this.pendingPositionUpdate;
        this.pendingPositionUpdate = null;
        if (!queuedPosition) return;
        this.setPositionAndSearch(
          queuedPosition.fen,
          queuedPosition.isNewGame,
          queuedPosition.positionCommand
        );
      });
    });
  }

  runWhenIdle(action) {
    const execute = () => {
      if (this.isSwitchingEngine) return;
      if (this.isEvaluating) {
        this.stopEvaluation(execute);
        return;
      }
      action();
      this.extension?.gameController?.updateEnginePosition(false);
    };
    this.stopEvaluation(execute);
  }

  applyExtensionOptions(optionUpdates = {}) {
    const nextEngineUrl = optionUpdates[EXTENSION_OPTION_KEY.EngineWebSocketUrl];
    if (nextEngineUrl && nextEngineUrl !== (this.targetEngineUrl || this.currentEngineUrl)) {
      this.uciOptionOverrides = Object.assign({}, optionUpdates.customEngineOptions);
      this.switchEngine(nextEngineUrl);
      return;
    }

    if (optionUpdates.uciButton) {
      const buttonOptionName = optionUpdates.uciButton;
      this.runWhenIdle(() => {
        if (this.supportedUciOptions.size === 0 || this.supportedUciOptions.has(buttonOptionName)) {
          this.sendUciCommand(`setoption name ${buttonOptionName}`);
          this.markEngineUnready();
        }
      });
      return;
    }

    if (optionUpdates.customEngineOptions) {
      this.uciOptionOverrides = Object.assign({}, optionUpdates.customEngineOptions);
      this.runWhenIdle(() => this.applyUciOptions(this.uciOptionOverrides));
      return;
    }

    const hasGoSettingsChanged = Object.keys(optionUpdates).some((optionKey) =>
      SEARCH_GO_OPTION_KEYS.has(optionKey)
    );
    if (hasGoSettingsChanged) {
      this.extension?.gameController?.updateEnginePosition(false);
      return;
    }

    if (this.candidateMoves.length > 0) {
      this.handleCandidateMoveUpdate(null, !this.isEvaluating);
    } else if (
      getExtensionOption(this.extension, EXTENSION_OPTION_KEY.LegitAutoMove) &&
      !this.isEvaluating &&
      this.isWebSocketOpen()
    ) {
      this.extension?.gameController?.updateEnginePosition(false);
    }
  }

  applyUciOptions(uciOptionsMap = null) {
    const targetUciOptions = uciOptionsMap || this.uciOptionOverrides;
    let hasSentAnyUciOption = false;

    for (const [previousOptionName, previousOptionValue] of Object.entries(this.appliedUciOptions)) {
      const nextOptionValue = Object.hasOwn(targetUciOptions, previousOptionName)
        ? targetUciOptions[previousOptionName]
        : undefined;
      if (hasUciOptionValue(nextOptionValue)) {
        continue;
      }

      const defaultValue = this.supportedUciOptions.get(previousOptionName);
      if (defaultValue !== undefined && String(previousOptionValue) !== String(defaultValue)) {
        this.sendUciCommand(
          defaultValue === ""
            ? `setoption name ${previousOptionName} value`
            : `setoption name ${previousOptionName} value ${defaultValue}`
        );
        hasSentAnyUciOption = true;
      }
      delete this.appliedUciOptions[previousOptionName];
    }

    for (const [optionName, optionValue] of Object.entries(targetUciOptions)) {
      if (!hasUciOptionValue(optionValue)) continue;
      if (this.supportedUciOptions.size === 0 || this.supportedUciOptions.has(optionName)) {
        this.sendUciCommand(`setoption name ${optionName} value ${optionValue}`);
        this.appliedUciOptions[optionName] = optionValue;
        hasSentAnyUciOption = true;
      }
    }
    if (hasSentAnyUciOption) {
      this.markEngineUnready();
    }
  }

  processEngineMessage(rawMessage) {
    if (!rawMessage) return;

    for (const rawLine of rawMessage.split(/\r?\n/)) {
      const uciLine = rawLine.trim();
      if (uciLine) {
        this.processEngineLine(uciLine);
      }
    }
  }

  handleUciOptionLine(uciLine) {
    const parsedUciOption = UciEngineClient.parseUciOptionLine(uciLine);
    if (parsedUciOption) {
      this.supportedUciOptions.set(
        parsedUciOption.name,
        parsedUciOption.hasDefault ? parsedUciOption.default : undefined
      );
    }
  }

  handleUciOk() {
    this.isEngineLoaded = true;
    this.reconnectAttempts = 0;
    this.fatalErrorMessage = null;
    this.applyUciOptions();
    if (this.readyCallbacks.length > 0) {
      this.sendIsReady();
    }
  }

  handleBookMovesLine(uciLine) {
    if (this.hasRequestedStop) return;
    const bookMoveTokens = uciLine
      .slice("info string book ".length)
      .trim()
      .toLowerCase()
      .split(/\s+/);
    for (const bookMoveToken of bookMoveTokens) {
      if (UCI_MOVE_RE.test(bookMoveToken)) {
        this.currentPositionBookMoves.add(bookMoveToken);
      }
    }
    if (this.currentPositionBookMoves.size > 0) {
      this.hasCurrentPositionBookHit = true;
    }
  }

  handleReadyOk() {
    if (this.pendingReadyCount > 0) {
      this.pendingReadyCount--;
    }
    if (this.pendingReadyCount > 0) return;

    this.hasSentIsReady = false;
    this.isEngineReady = true;
    while (this.isEngineReady && this.readyCallbacks.length > 0) {
      const readyCallback = this.readyCallbacks.shift();
      readyCallback();
    }
    if (!this.isEngineReady && this.readyCallbacks.length > 0) {
      this.sendIsReady();
    }
  }

  handleInfoLine(uciLine) {
    if (
      this.hasRequestedStop ||
      !uciLine.includes(" pv ") ||
      /\b(?:upperbound|lowerbound)\b/.test(uciLine)
    ) {
      return;
    }

    const pvMatch = uciLine.match(UciEngineClient.INFO_PV_RE);
    if (!pvMatch) return;
    const depthMatch = uciLine.match(UciEngineClient.INFO_DEPTH_RE);
    const scoreMatch = uciLine.match(UciEngineClient.INFO_SCORE_RE);
    if (!depthMatch || !scoreMatch) return;

    const searchDepth = parseInt(depthMatch[1], 10);
    const scoreUnit = scoreMatch[1];
    const numericScore = parseInt(scoreMatch[2], 10);
    const centipawns = scoreUnit === "cp" ? numericScore : null;
    const mateInMoves = scoreUnit === "mate" ? numericScore : null;
    this.handleCandidateMoveUpdate(
      new CandidateMove(pvMatch[1], searchDepth, centipawns, mateInMoves),
      false
    );
  }

  handleBestMoveLine(uciLine) {
    const bestMoveMatch = uciLine.match(UciEngineClient.BESTMOVE_RE);
    if (!bestMoveMatch) return;

    if (this.staleBestMovesToIgnore > 0) {
      this.staleBestMovesToIgnore--;
      return;
    }
    if (this.stopFallbackTimeoutId !== null) {
      clearTimeout(this.stopFallbackTimeoutId);
      this.stopFallbackTimeoutId = null;
    }
    this.isEvaluating = false;
    const hadRequestedStop = this.hasRequestedStop;
    this.hasRequestedStop = false;

    const completionCallbacks = this.stopCompletionCallbacks;
    this.stopCompletionCallbacks = [];
    completionCallbacks.forEach((completionCallback) => completionCallback());

    const bestUciMove = bestMoveMatch[1].toLowerCase();
    const isNullBestMove =
      bestUciMove === "(none)" ||
      bestUciMove === "0000" ||
      bestUciMove.slice(0, 2) === bestUciMove.slice(2, 4);
    if (hadRequestedStop || isNullBestMove) return;

    const existingCandidate = this.candidateMoves.find(
      (candidate) => candidate.uciMove === bestUciMove
    );
    const resolvedCandidate =
      existingCandidate ||
      new CandidateMove(
        bestUciMove,
        getNonNegativeIntOption(this.extension, EXTENSION_OPTION_KEY.Depth, 1) || 1,
        null,
        null
      );
    this.handleCandidateMoveUpdate(resolvedCandidate, true);
  }

  processEngineLine(uciLine) {
    if (uciLine.startsWith("option name ")) {
      this.handleUciOptionLine(uciLine);
    } else if (uciLine === "uciok") {
      this.handleUciOk();
    } else if (uciLine.startsWith("info string Error:")) {
      this.fatalErrorMessage = uciLine.slice("info string ".length);
      console.error(`[BetterMint] ${this.fatalErrorMessage}`);
    } else if (uciLine.startsWith("info string book ")) {
      this.handleBookMovesLine(uciLine);
    } else if (uciLine === "readyok") {
      this.handleReadyOk();
    } else if (uciLine.startsWith("info ")) {
      this.handleInfoLine(uciLine);
    } else if (uciLine.startsWith("bestmove ")) {
      this.handleBestMoveLine(uciLine);
    }
  }

  setPositionAndSearch(fen = null, isNewGame = true, positionCommand = null) {
    const startSearchForPosition = () => {
      const isSamePosition = !isNewGame && fen !== null && fen === this.currentPositionFen;
      if (isNewGame) {
        this.previousPositionCandidateMoves = [];
        this.previousPositionBookMoves = new Set();
        this.lastAutoMovedFen = null;
      } else if (!isSamePosition) {
        this.previousPositionCandidateMoves = this.candidateMoves;
        this.previousPositionBookMoves = new Set(this.currentPositionBookMoves);
        this.lastAutoMovedFen = null;
      }
      this.currentPositionFen = fen;
      this.candidateMoves = [];
      this.currentPositionBookMoves = new Set();
      this.hasCurrentPositionBookHit = false;
      const resolvedPositionCommand =
        positionCommand || (fen !== null ? `position fen ${fen}` : null);
      if (resolvedPositionCommand !== null) this.sendUciCommand(resolvedPositionCommand);
      this.startSearch();
    };
    this.onReady(() => {
      if (isNewGame) {
        this.markEngineUnready();
        this.sendUciCommand("ucinewgame");
        this.onReady(startSearchForPosition);
      } else {
        startSearchForPosition();
      }
    });
  }

  analyzeLastMove() {
    const gameController = this.extension.gameController;
    const lastPlayedMove = gameController.chessComGame.getLastMove();
    if (!lastPlayedMove) return;

    const lastPlayedUci = formatMoveToUci(lastPlayedMove);
    const isBookMove = Boolean(
      (lastPlayedUci && this.previousPositionBookMoves?.has(lastPlayedUci)) ||
      this.hasCurrentPositionBookHit
    );

    let moveQuality = isBookMove ? "Book" : null;
    if (!moveQuality && this.previousPositionCandidateMoves.length > 0 && this.candidateMoves.length > 0) {
      const previousBestMove = this.previousPositionCandidateMoves[0];
      if (resolveLegalMove([lastPlayedMove], previousBestMove)) {
        moveQuality = "BestMove";
      } else {
        const expectedPointsBefore = UciEngineClient.evalToExpectedPoints(previousBestMove);
        const expectedPointsOpponent = UciEngineClient.evalToExpectedPoints(this.candidateMoves[0]);
        if (expectedPointsBefore !== null && expectedPointsOpponent !== null) {
          const expectedPointsAfter = 1 - expectedPointsOpponent;
          const expectedPointsLoss = expectedPointsBefore - expectedPointsAfter;
          if (
            expectedPointsBefore >= 0.90 &&
            expectedPointsAfter >= 0.40 &&
            expectedPointsAfter <= 0.65
          ) {
            moveQuality = "MissedWin";
          } else {
            const matchedThreshold = UciEngineClient.EXPECTED_POINTS_LOSS_THRESHOLDS.find(
              ([maxExpectedPointsLoss]) => expectedPointsLoss <= maxExpectedPointsLoss
            );
            moveQuality = matchedThreshold ? matchedThreshold[1] : "Blunder";
          }
        }
      }
    }
    gameController.showMoveAnalysis(lastPlayedMove.to, moveQuality);
  }

  handleCandidateMoveUpdate(candidateMove = null, isBestMove = false) {
    let hasSelectedBestMove = false;
    let hasChangedCandidates = false;
    if (candidateMove !== null) {
      const existingIndex = this.candidateMoves.findIndex(
        (existingMove) => existingMove.uciMove === candidateMove.uciMove
      );
      if (existingIndex === -1) {
        this.candidateMoves.push(candidateMove);
        hasChangedCandidates = true;
      } else if (
        !isBestMove &&
        candidateMove.searchDepth >= this.candidateMoves[existingIndex].searchDepth
      ) {
        this.candidateMoves[existingIndex] = candidateMove;
        hasChangedCandidates = true;
      }
      if (isBestMove) hasSelectedBestMove = true;
    } else if (isBestMove && this.candidateMoves.length > 0) {
      hasSelectedBestMove = true;
    }

    if (hasChangedCandidates) {
      this.candidateMoves.sort(UciEngineClient.compareCandidateMoves);
    }

    const multiPvCount = Math.max(1, parseInt(this.uciOptionOverrides["MultiPV"], 10) || 1);

    if (!hasSelectedBestMove && candidateMove !== null) {
      this.extension.gameController.renderMoveHints(this.candidateMoves.slice(0, multiPvCount));
      return;
    }

    if (hasSelectedBestMove && candidateMove !== null) {
      const bestMoveIndex = this.candidateMoves.indexOf(candidateMove);
      if (bestMoveIndex > 0) {
        this.candidateMoves.splice(bestMoveIndex, 1);
        this.candidateMoves.unshift(candidateMove);
      }
    }
    const topCandidateMoves = this.candidateMoves.slice(0, multiPvCount);

    if (topCandidateMoves.length > 0) {
      this.extension.gameController.renderMoveHints(topCandidateMoves);

      if (hasSelectedBestMove && getExtensionOption(this.extension, EXTENSION_OPTION_KEY.MoveAnalysis)) {
        this.analyzeLastMove();
      }
    }

    if (hasSelectedBestMove && topCandidateMoves[0]) {
      this.scheduleAutoMove(topCandidateMoves[0]);
    }
  }

  scheduleAutoMove(bestCandidateMove) {
    const gameController = this.extension.gameController;
    const chessComGame = gameController.chessComGame;
    const canExecuteAutoMove = () =>
      getExtensionOption(this.extension, EXTENSION_OPTION_KEY.LegitAutoMove) &&
      chessComGame.getPlayingAs() === chessComGame.getTurn() &&
      !UciEngineClient.NON_PLAYING_MODES.has(getGameModeName(chessComGame.getMode()));

    if (!canExecuteAutoMove()) return;

    const activeBoardFen = chessComGame.getFEN();
    if (this.currentPositionFen && this.currentPositionFen !== activeBoardFen) {
      return;
    }
    if (gameController.autoMoveTimeoutId !== null || this.lastAutoMovedFen === activeBoardFen) {
      return;
    }

    const matchedLegalMove = resolveLegalMove(chessComGame.getLegalMoves(), bestCandidateMove);
    if (!matchedLegalMove) return;

    const movePayload = Object.assign({}, matchedLegalMove, { userGenerated: true });
    if (bestCandidateMove.promotion) {
      movePayload.promotion = bestCandidateMove.promotion;
    }

    const executeAutoMove = () => {
      if (!canExecuteAutoMove() || chessComGame.getFEN() !== activeBoardFen) {
        return;
      }
      try {
        const moveOutcome = chessComGame.move(movePayload);
        if (moveOutcome !== false && chessComGame.getFEN() === activeBoardFen) {
          this.lastAutoMovedFen = activeBoardFen;
        }
      } catch (moveError) {
        console.error("[BetterMint] Failed to execute auto move:", moveError);
      }
    };

    const targetDelayMs = this.calculateAutoMoveDelayMs(bestCandidateMove);
    const elapsedTurnMs = performance.now() - gameController.turnStartTimestampMs;
    const remainingDelayMs = Math.max(0, targetDelayMs - elapsedTurnMs);

    if (remainingDelayMs <= 0) {
      executeAutoMove();
    } else {
      gameController.autoMoveTimeoutId = setTimeout(() => {
        gameController.autoMoveTimeoutId = null;
        executeAutoMove();
      }, remainingDelayMs);
    }
  }
}

class BetterMintExtension {
  constructor(chessboardElement, initialExtensionOptions) {
    this.extensionOptions = Object.assign({}, initialExtensionOptions);
    this.lastAutoQueueClickMs = 0;
    this.gameController = new GameController(this, chessboardElement);
    this.engineClient = new UciEngineClient(this);
    window.addEventListener(
      "BetterMintUpdateOptions",
      (optionsEvent) => {
        if (!optionsEvent.detail || typeof optionsEvent.detail !== "object") return;
        this.extensionOptions = Object.assign({}, this.extensionOptions, optionsEvent.detail);
        this.gameController.applyExtensionOptions();
        this.engineClient.applyExtensionOptions(optionsEvent.detail);
      },
      false
    );
  }
}

let activeExtension = null;
let pendingBoardElement = null;
let pendingOptionsPromise = null;

function attachBoardController(chessboardElement) {
  activeExtension.gameController.destroy();
  activeExtension.gameController = new GameController(activeExtension, chessboardElement);
  activeExtension.gameController.updateEnginePosition(true);
}

async function initializeBetterMintExtension(chessboardElement) {
  pendingBoardElement = chessboardElement;
  if (activeExtension) {
    attachBoardController(chessboardElement);
    return;
  }

  if (pendingOptionsPromise) return;
  pendingOptionsPromise = requestExtensionOptions();
  try {
    const loadedOptions = await pendingOptionsPromise;
    const targetBoardElement = pendingBoardElement;
    pendingBoardElement = null;
    if (targetBoardElement) {
      activeExtension = new BetterMintExtension(targetBoardElement, loadedOptions);
    }
  } finally {
    pendingOptionsPromise = null;
  }
}

if (typeof document !== "undefined") {
  let activeBoardElement = null;
  let boardReadyIntervalId = null;

  const tryAttachBoard = (candidateBoard) => {
    if (!candidateBoard || candidateBoard === activeBoardElement) return false;
    if (candidateBoard.game) {
      activeBoardElement = candidateBoard;
      if (boardReadyIntervalId !== null) {
        clearInterval(boardReadyIntervalId);
        boardReadyIntervalId = null;
      }
      initializeBetterMintExtension(candidateBoard);
      return true;
    }
    return false;
  };

  const watchForBoardGameReady = (candidateBoard) => {
    if (tryAttachBoard(candidateBoard) || boardReadyIntervalId !== null) return;
    let pollAttempts = 0;
    boardReadyIntervalId = setInterval(() => {
      pollAttempts++;
      const currentBoard = candidateBoard.isConnected
        ? candidateBoard
        : document.querySelector(CHESSBOARD_SELECTOR);
      if (tryAttachBoard(currentBoard) || pollAttempts >= 200) {
        clearInterval(boardReadyIntervalId);
        boardReadyIntervalId = null;
      }
    }, 50);
  };

  let isBoardScanScheduled = false;
  const scheduleBoardScan = () => {
    if (isBoardScanScheduled || activeBoardElement?.isConnected) return;
    isBoardScanScheduled = true;
    requestAnimationFrame(() => {
      isBoardScanScheduled = false;
      if (activeBoardElement?.isConnected) return;
      if (activeBoardElement) {
        activeBoardElement = null;
        if (activeExtension) {
          activeExtension.gameController.evalBarSyncHandler?.();
          activeExtension.gameController.clearAutoMoveTimer();
          activeExtension.engineClient.stopEvaluation();
        }
      }
      const detectedBoard = document.querySelector(CHESSBOARD_SELECTOR);
      if (detectedBoard) {
        watchForBoardGameReady(detectedBoard);
      }
    });
  };

  const boardObserver = new MutationObserver((mutationRecords) => {
    if (activeBoardElement?.isConnected) return;
    if (!activeBoardElement && !hasAddedElementMutation(mutationRecords)) return;
    scheduleBoardScan();
  });

  const existingBoardElement = document.querySelector(CHESSBOARD_SELECTOR);
  if (existingBoardElement) {
    watchForBoardGameReady(existingBoardElement);
  }
  boardObserver.observe(document, {
    childList: true,
    subtree: true
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    BetterMintExtension,
    UciEngineClient,
    GameController,
    CandidateMove,
    EXTENSION_OPTION_KEY,
    resolveLegalMove,
    formatMoveToUci,
    buildUciPositionCommand,
    STANDARD_STARTPOS_FEN,
    formatEvaluationDisplay,
    getEvalBarOffsetPx
  };
}
})();
