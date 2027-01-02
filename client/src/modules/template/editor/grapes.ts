import grapesjs, { type Component, type Editor } from 'grapesjs';
import 'grapesjs/dist/css/grapes.min.css';
import '../styles/grapesBuilderTheme.css';
import { configurePanels } from './panels';
import { applyHeadlessEditor } from './headless';
import { registerArivuBlocks } from './blocks';
import { registerCommands } from './commands';
import { registerTraits } from './traits';
import { setupExternalBlockDrop } from './dragDrop';
import { patchComponentCanMove } from './componentCanMove';
import { resolveEditorPlugins } from './plugins';
import { resolveCanvasFrameCss } from './canvasFrameCss';
import { configureComponentToolbar } from './componentActions';
import { registerArivuComponents } from './arivuComponents';
import { applyPageDimensions, parseDimensionPx, setupPageLayout } from './pageDimensions';
import { registerLineItemComponent } from './lineItemComponent';
import { configureRteToolbarVisibility } from './rteToolbar';
import { bindSupplementalCss } from './supplementalCssStore';
import { bindCanvasImageRefresh } from './canvasImageSrc';

export interface GrapesEditorOptions {
  height?: string;
  width?: string;
  outputFormat?: string;
  canvasWidth?: string;
  canvasHeight?: string;
}

/** Grapes reuses component views when the canvas reloads (tab switch) but strips their DOM events. */
function bindViewEventsOnCanvasReload(editor: Editor): void {
  const visit = (component: Component) => {
    component.view?.delegateEvents();
    component.components().forEach(visit);
  };
  editor.on('canvas:frame:load:body', () => {
    const wrapper = editor.getWrapper();
    if (wrapper) visit(wrapper);
  });
}

export function initGrapesEditor(container: HTMLElement, options: GrapesEditorOptions = {}): Editor {
  const outputFormat = options.outputFormat || 'pdf';
  const { plugins, pluginsOpts } = resolveEditorPlugins(outputFormat);

  const editor = grapesjs.init({
    container,
    height: options.height ?? '100%',
    width: options.width ?? 'auto',
    storageManager: false,
    noticeOnUnload: false,
    showDevices: false,
    ...configurePanels(),
    blockManager: { custom: true },
    layerManager: { custom: true },
    styleManager: { custom: true },
    selectorManager: { custom: true },
    traitManager: { custom: true },
    plugins,
    pluginsOpts,
    canvasCss: resolveCanvasFrameCss(outputFormat),
    canvas: {
      styles: [],
      allowExternalDrop: true
    },
    deviceManager: {
      devices: [
        { name: 'Desktop', width: '' },
        { name: 'Tablet', width: '768px', widthMedia: '992px' },
        { name: 'Mobile', width: '375px', widthMedia: '480px' }
      ]
    }
  });

  applyHeadlessEditor(editor);
  const isEmail = outputFormat === 'email';
  setupPageLayout(editor, { isEmail });
  configureComponentToolbar(editor);
  registerArivuComponents(editor);
  registerArivuBlocks(editor, outputFormat);
  if (!isEmail) {
    registerLineItemComponent(editor);
  }
  registerCommands(editor);
  registerTraits(editor);
  patchComponentCanMove(editor);
  setupExternalBlockDrop(editor);
  configureRteToolbarVisibility(editor);
  bindSupplementalCss(editor);
  bindCanvasImageRefresh(editor);
  bindViewEventsOnCanvasReload(editor);

  const pageWidth = parseDimensionPx(options.canvasWidth);
  const pageHeight = parseDimensionPx(options.canvasHeight);
  if (pageWidth && pageHeight) {
    editor.on('load', () => {
      applyPageDimensions(editor, {
        dimensions: { width: pageWidth, height: pageHeight },
        isEmail: outputFormat === 'email'
      });
    });
  }

  if (options.canvasWidth) {
    editor.setDevice('Desktop');
  }

  return editor;
}

export type { Editor };
