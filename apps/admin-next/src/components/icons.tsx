import arrowsRotate from '@iconify-icons/fa7-solid/arrows-rotate';
import ban from '@iconify-icons/fa7-solid/ban';
import bars from '@iconify-icons/fa7-solid/bars';
import bell from '@iconify-icons/fa7-solid/bell';
import bookBookmark from '@iconify-icons/fa7-solid/book-bookmark';
import bookOpen from '@iconify-icons/fa7-solid/book-open';
import brain from '@iconify-icons/fa7-solid/brain';
import clock from '@iconify-icons/fa7-solid/clock';
import clockRotateLeft from '@iconify-icons/fa7-solid/clock-rotate-left';
import cloudArrowDown from '@iconify-icons/fa7-solid/cloud-arrow-down';
import code from '@iconify-icons/fa7-solid/code';
import codeMerge from '@iconify-icons/fa7-solid/code-merge';
import commentDots from '@iconify-icons/fa7-solid/comment-dots';
import comments from '@iconify-icons/fa7-solid/comments';
import copy from '@iconify-icons/fa7-solid/copy';
import database from '@iconify-icons/fa7-solid/database';
import desktop from '@iconify-icons/fa7-solid/desktop';
import doorClosed from '@iconify-icons/fa7-solid/door-closed';
import download from '@iconify-icons/fa7-solid/download';
import ellipsis from '@iconify-icons/fa7-solid/ellipsis';
import eye from '@iconify-icons/fa7-solid/eye';
import eyeSlash from '@iconify-icons/fa7-solid/eye-slash';
import gear from '@iconify-icons/fa7-solid/gear';
import gripLines from '@iconify-icons/fa7-solid/grip-lines';
import headset from '@iconify-icons/fa7-solid/headset';
import heartPulse from '@iconify-icons/fa7-solid/heart-pulse';
import images from '@iconify-icons/fa7-solid/images';
import language from '@iconify-icons/fa7-solid/language';
import lightbulb from '@iconify-icons/fa7-solid/lightbulb';
import list from '@iconify-icons/fa7-solid/list';
import moon from '@iconify-icons/fa7-solid/moon';
import paperPlane from '@iconify-icons/fa7-solid/paper-plane';
import pen from '@iconify-icons/fa7-solid/pen';
import play from '@iconify-icons/fa7-solid/play';
import puzzlePiece from '@iconify-icons/fa7-solid/puzzle-piece';
import rightFromBracket from '@iconify-icons/fa7-solid/right-from-bracket';
import robot from '@iconify-icons/fa7-solid/robot';
import rotateLeft from '@iconify-icons/fa7-solid/rotate-left';
import scroll from '@iconify-icons/fa7-solid/scroll';
import sliders from '@iconify-icons/fa7-solid/sliders';
import sun from '@iconify-icons/fa7-solid/sun';
import tableCellsLarge from '@iconify-icons/fa7-solid/table-cells-large';
import tableColumns from '@iconify-icons/fa7-solid/table-columns';
import wandMagicSparkles from '@iconify-icons/fa7-solid/wand-magic-sparkles';
import waveSquare from '@iconify-icons/fa7-solid/wave-square';
import wrench from '@iconify-icons/fa7-solid/wrench';
import { ArrowRightIcon, type BuiltinIconProps, ChevronRightIcon, Icon, type IconData } from '@tuuject/koi-react/icons';
import { css } from '@tuuject/koi-react/styled-system/css';

// Business icons from Font Awesome Free Solid, rendered by Koi's Icon in currentColor like Koi's own. Koi's
// built-ins (close, check, chevrons, search, plus, trash, upload, external, info / warning / error) are imported
// from `@tuuject/koi-react/icons` directly; only what Koi doesn't ship lives here.
/**
 * `mirrored` marks a glyph that points along the reading direction; Koi flips it
 * under `:dir(rtl)` (`.koi-mirror`), which is a `transform`. A control that also
 * turns the glyph (a disclosure chevron opening downward) therefore rotates with
 * the independent `rotate` property, which composes with that transform.
 */
function icon(data: IconData, mirrored = false) {
  return (props: BuiltinIconProps) => <Icon icon={data} mirrored={mirrored} {...props} />;
}

// Navigation groups.
export const MonitorIcon = icon(desktop);
export const ActivityIcon = icon(clockRotateLeft);
export const DatabaseIcon = icon(database);
export const MediaIcon = icon(images);
export const SlidersIcon = icon(sliders);
export const TelegramIcon = icon(paperPlane);
export const DiscordIcon = icon(headset);
export const SettingsIcon = icon(gear);

/**
 * A disclosure chevron: closed it points along the reading direction (right, mirrored to left under RTL),
 * open it points down in both. `rotate` (not `transform`) composes with the RTL mirror, which is a
 * transform; its sign flips too, because a mirrored chevron rotated +90° would point up.
 */
export const disclosureChevronClass = css({
  flexShrink: '0',
  transitionProperty: 'rotate',
  transitionDuration: 'token(durations.check)',
  transitionTimingFunction: 'token(easings.spring)',
  '[open] > summary > &': { rotate: '90deg' },
  '[dir="rtl"] [open] > summary > &': { rotate: '-90deg' },
});

// Directional glyphs: Koi's own icons are already marked `mirrored`.
export const NextIcon = ChevronRightIcon;
export const ForwardIcon = ArrowRightIcon;

// Shell controls.
export const MenuIcon = icon(bars);
// Free Solid has no sidebar glyph; two columns reads closest (as in the Koi admin template).
export const PanelLeftIcon = icon(tableColumns);
// Horizontal bars: "put the navigation in a row".
export const RowsIcon = icon(gripLines);
export const ListViewIcon = icon(list);
export const GridViewIcon = icon(tableCellsLarge);
export const SunIcon = icon(sun);
export const MoonIcon = icon(moon);
export const LanguageIcon = icon(language);
// The bracket opens toward the door: it points the other way in RTL.
export const LogoutIcon = icon(rightFromBracket, true);

// Actions.
export const EditIcon = icon(pen);
export const CodeIcon = icon(code);
export const CancelIcon = icon(ban);
export const MoreIcon = icon(ellipsis);
export const HealthIcon = icon(heartPulse);
export const WrenchIcon = icon(wrench);
export const RefreshIcon = icon(arrowsRotate);
// Pulling the current capabilities down from the upstream catalog.
export const SyncIcon = icon(cloudArrowDown);
export const ResetIcon = icon(rotateLeft);
export const DownloadIcon = icon(download);
export const CopyIcon = icon(copy);
export const EyeIcon = icon(eye);
export const EyeOffIcon = icon(eyeSlash);
export const MergeIcon = icon(codeMerge);
export const SendIcon = icon(paperPlane);

// Content markers.
export const ClockIcon = icon(clock);
export const AlarmIcon = icon(bell);
export const PlayIcon = icon(play);
export const BrainIcon = icon(brain);
export const ScrollIcon = icon(scroll);
export const BookOpenIcon = icon(bookOpen);
export const LibraryIcon = icon(bookBookmark);
export const ChatIcon = icon(comments);
export const ChatTextIcon = icon(commentDots);
export const PulseIcon = icon(waveSquare);
export const SparklesIcon = icon(wandMagicSparkles);
export const GateIcon = icon(doorClosed);
export const LightbulbIcon = icon(lightbulb);
export const RobotIcon = icon(robot);
export const PuzzleIcon = icon(puzzlePiece);
