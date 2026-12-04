import type {Language, LanguageDescription, LanguageSupport} from '@codemirror/language';
import type {StateCommand} from '@codemirror/state';
import type {MausmarkParser, ParseMode} from 'mausmark';

export interface MausmarkConfig {
  /** An initialized parser from `createParser()`. */
  parser: MausmarkParser;
  /** Parse mode flags. Default: `ParseMode.COMMONMARK | ParseMode.NO_TABLE`. */
  dialect?: ParseMode;
  /** Languages for fenced code, matched by the info string. */
  codeLanguages?: readonly LanguageDescription[] | ((info: string) => Language | LanguageDescription | null);
  /** Language for code blocks without a matching info string. */
  defaultCodeLanguage?: Language | LanguageSupport;
  /** Language nested in HTML blocks and inline tags. Default: none. */
  htmlTagLanguage?: Language | LanguageSupport;
  /** Bind Enter and Backspace to the markup commands. Default: true. */
  addKeymap?: boolean;
}

export declare function mausmark(config: MausmarkConfig): LanguageSupport;
/** Continue list and quote markup on a new line. */
export declare const insertNewlineContinueMarkup: StateCommand;
/** Delete one level of list or quote markup before the cursor. */
export declare const deleteMarkupBackward: StateCommand;
