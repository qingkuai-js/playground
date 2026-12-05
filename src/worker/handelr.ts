import type Monaco from "monaco-editor-core"
import type { Color } from "vscode-languageserver-types"
import type { MessageBoxProps } from "../types/component"
import type { InsertSnippetParams } from "qingkuai-language-service"
import type { Model, WorkerHandlerBaseParam } from "../types/communication"
import type {
    MonacoCodeLensItemWithOriginal,
    MonacoCompletionItemWithOriginal
} from "../types/monaco"

import {
    fsMap,
    adapter,
    cssSourceMap,
    handlerPms,
    deleteFile,
    projectKind,
    interCompileCache,
    scriptVersion,
    prettierAndPlugins
} from "./state"
import { PATH_IMPLEMENTATION } from "./mock"
import { Handlers } from "../util/constants"
import { qingkuaiLanguageService } from "../util/loadpkg"
import { isQingkuaiFile, isString } from "../util/assert"
import { loadTypescriptAndQingkuaiCompiler } from "./load"
import { compileToInterCode, compileToRuntime, getInterCompileResultByPath } from "./compile"

const {
    rename,
    format,
    doHover,
    doComplete,
    getCodeLens,
    prepareRename,
    getDiagnostic,
    getInlayHint,
    findReferences,
    findDefinitions,
    resolveCodeLens,
    getSignatureHelp,
    getDocumentColors,
    findImplementations,
    findTypeDefinitions,
    getColorPresentations,
    resolveScriptBlockCompletion
} = qingkuaiLanguageService

self.onmessage = async ({ data: { id, name, arg } }: { data: WorkerHandlerBaseParam }) => {
    const response = (arg: any) => {
        self.postMessage({ id, name, arg })
    }

    try {
        await handleWorkerMessage({ id, name, arg }, response)
    } catch (e: any) {
        // 临时排障通道：worker 内的异常不会冒泡到页面控制台，先原样回传
        self.postMessage({
            id,
            name,
            arg: null,
            error: (e?.stack ?? String(e)).slice(0, 800)
        })
    }
}

async function handleWorkerMessage(
    { name, arg }: WorkerHandlerBaseParam,
    response: (arg: any) => void
) {
    // 等待typescript语言服务创建完成
    if (name === Handlers.LoadCore) {
        return (
            await loadTypescriptAndQingkuaiCompiler(arg.tsVersion, arg.qingkuaiVersion),
            response(null)
        )
    }
    if (handlerPms.state === "pending") {
        await handlerPms
    }
    switch (name) {
        case Handlers.DeleteFile: {
            return response(await _deleteFile(arg))
        }
        case Handlers.CodeLens: {
            return response(await _codeLens(arg))
        }
        case Handlers.GetDocumentColors: {
            return response(_getDocumentColors(arg))
        }
        case Handlers.FormatDocument: {
            return response(await _formatDocument(arg))
        }
        case Handlers.GetDiagnostic: {
            return response(await _getDiagnostics(arg))
        }
        case Handlers.ResolveCodeLens: {
            return response(await _resolveCodeLens(arg))
        }
        case Handlers.ResolveCompletionItem: {
            return response(await _resolveCompletionItem(arg))
        }
        case Handlers.Hover: {
            return response(await _doHover(arg.model, arg.offset))
        }
        case Handlers.PrepareRename: {
            return response(await _prepareRename(arg.model, arg.offset))
        }
        case Handlers.FindReferences: {
            return response(await _findReferences(arg.model, arg.offset))
        }
        case Handlers.FindDefinitions: {
            return response(await _findDefinitions(arg.model, arg.offset))
        }
        case Handlers.FindTypeDefinitions: {
            return response(await _findTypeDefinitions(arg.model, arg.offset))
        }
        case Handlers.GetInlayHints: {
            return response(await _getInlayHints(arg.model))
        }
        case Handlers.Rename: {
            return response(await _rename(arg.model, arg.offset, arg.newName))
        }
        case Handlers.FindImplementations: {
            return response(await _findImplementations(arg.model, arg.offset))
        }
        case Handlers.GetColorPresentations: {
            return response(_getColorPresentations(arg.model, arg.range, arg.color))
        }
        case Handlers.GetCompileResult: {
            return response(await _getCompileResult(arg.model, arg.debug, arg.comment))
        }
        case Handlers.GetSignatureHelp: {
            return response(await _getSignatureHelp(arg.model, arg.offset, arg.context))
        }
        case Handlers.GetCompletions: {
            return response(
                await _doComplete(arg.model, arg.offset, arg.triggerKind, arg.triggerCharacter)
            )
        }
    }
}

function isCssFile(uri: string) {
    return PATH_IMPLEMENTATION.ext(uri) === ".css"
}

async function _deleteFile(fileName: string) {
    deleteFile(fileName)
    fsMap.delete(fileName)
    cssSourceMap.delete(fileName)
    interCompileCache.delete(fileName)
    scriptVersion.delete(fileName)
}

async function _getCompileResult(model: Model, debug: boolean, comment: boolean) {
    return await compileToRuntime(model, debug, comment)
}

async function _codeLens(model: Model) {
    if ((compileToInterCode(model), isCssFile(model.uri))) {
        return []
    }
    return await getCodeLens(
        compileToInterCode(model),
        (fileName) => {
            return adapter.service.getNavigationTree(fileName)
        },
        () => {
            return {
                referencesCodeLens: {
                    enabled: true,
                    showOnAllFunctions: true
                },
                implementationsCodeLens: {
                    enabled: true,
                    showOnInterfaceMethods: true
                }
            }
        }
    )
}

async function _resolveCodeLens(codeLens: MonacoCodeLensItemWithOriginal) {
    return await resolveCodeLens(codeLens._ori, (fileName, pos, type) => {
        switch (type) {
            case "reference": {
                return adapter.service.getReferences({
                    pos,
                    fileName
                })
            }
            case "implementation": {
                return adapter.service.getImplementations({
                    pos,
                    fileName
                })
            }
        }
    })
}

async function _doHover(model: Model, offset: number) {
    const cr = compileToInterCode(model)
    const languageServiceRet = await doHover(
        cr,
        offset,
        () => {
            return {
                references: true,
                documentation: true
            }
        },
        (fileName, pos) => {
            return adapter.service.getHoverTip({
                pos,
                fileName
            })
        }
    )
    return languageServiceRet
}

async function _getDiagnostics(model: Model) {
    if ((compileToInterCode(model), isCssFile(model.uri))) {
        return []
    }

    const cr = compileToInterCode(model)
    const ret = await getDiagnostic(cr, (fileName) => {
        return adapter.service.getDiagnostics(fileName)
    })
    cr.styleDescriptors.forEach((item) => {
        if (item.lang !== "css") {
            ret.push({
                message: `The ${item.lang} pre-processor is not supported in playground for the moment.`,
                range: cr.getVscodeRange(...item.startTagOpenRange)
            })
        }
    })
    return ret
}

async function _doComplete(
    model: Model,
    offset: number,
    triggerKind: number,
    triggerCharacter: string
) {
    const cr = compileToInterCode(model)
    return await doComplete(
        cr,
        offset,
        triggerCharacter,
        projectKind,
        _insertSnippet,
        (fileName) => {
            return adapter.service.getComponentTagCompletions(fileName)
        },
        (fileName, pos) => {
            return adapter.service.getAttributeCompletions({ fileName, pos })
        },
        (fileName, pos) => {
            return adapter.service.getCompletionInfo({
                pos,
                fileName,
                triggerKind,
                triggerCharacter
            })
        },
        triggerKind as any
    )
}

async function _getSignatureHelp(
    model: Model,
    offset: number,
    context: Monaco.languages.SignatureHelpContext
) {
    const cr = compileToInterCode(model)
    return await getSignatureHelp(
        cr,
        offset,
        context as any,
        (fileName, pos, isRetrigger, triggerCharacter) => {
            return adapter.service.getSignatureHelp({
                pos,
                fileName,
                isRetrigger,
                triggerCharacter
            })
        }
    )
}

async function _resolveCompletionItem(item: MonacoCompletionItemWithOriginal) {
    return resolveScriptBlockCompletion(item._ori, getInterCompileResultByPath, (item) =>
        adapter.service.getCompletionDetail(item.data)
    )
}

async function _prepareRename(model: Model, offset: number) {
    return await prepareRename(compileToInterCode(model), offset, (cr, pos) => {
        return adapter.service.getAndConvertPrepareRenameLocation({
            pos,
            fileName: cr.filePath
        })
    })
}

async function _rename(model: Model, offset: number, newName: string) {
    return await rename(
        compileToInterCode(model),
        offset,
        newName,
        getInterCompileResultByPath,
        (fileName, pos) => {
            return adapter.service.getRenameLocations({
                pos,
                fileName
            })
        }
    )
}

async function _formatDocument(model: Model) {
    if (!isQingkuaiFile(model.uri)) {
        const cr = compileToInterCode(model)
        const isTS = cr.scriptDescriptor.isTS
        const isCSS = !!cr.styleDescriptors[0]
        const [prettier, ...plugins] = prettierAndPlugins
        return [
            {
                newText: await prettier.format(model.source, {
                    plugins,
                    ...cr.config!.prettierConfig,
                    parser: isCSS ? "css" : isTS ? "babel-ts" : "babel"
                }),
                range: cr.getVscodeRange(0, cr.document.getText().length)
            }
        ]
    }
    return await format(prettierAndPlugins, compileToInterCode(model), (msg) =>
        _showMessage("error", msg)
    )
}

async function _findDefinitions(model: Model, offset: number) {
    return await findDefinitions(compileToInterCode(model), offset, _resolveFilePath, (cr, pos) => {
        return adapter.service.getDefinitions({
            pos,
            fileName: cr.filePath
        })
    })
}

async function _findTypeDefinitions(model: Model, offset: number) {
    return await findTypeDefinitions(compileToInterCode(model), offset, (fileName, pos) => {
        return adapter.service.getTypeDefinitions({
            pos,
            fileName
        })
    })
}

async function _getInlayHints(model: Model) {
    if ((compileToInterCode(model), isCssFile(model.uri))) {
        return []
    }
    return await getInlayHint(compileToInterCode(model), (fileName) => {
        return adapter.service.getInlayHints(fileName)
    })
}

async function _findImplementations(model: Model, offset: number) {
    return await findImplementations(compileToInterCode(model), offset, (fileName, pos) => {
        return adapter.service.getImplementations({
            pos,
            fileName
        })
    })
}

async function _findReferences(model: Model, offset: number) {
    return await findReferences(compileToInterCode(model), offset, (fileName, pos) => {
        return adapter.service.getReferences({
            pos,
            fileName
        })
    })
}

function _getDocumentColors(model: Model) {
    return getDocumentColors(compileToInterCode(model))
}

function _insertSnippet(param: string | InsertSnippetParams) {
    const paramIsString = isString(param)
    self.postMessage({
        name: Handlers.insertSnippet,
        text: paramIsString ? param : param.text,
        command: paramIsString ? undefined : param.command
    })
}

function _showMessage(type: MessageBoxProps["type"], value: string) {
    self.postMessage({ value, type, name: Handlers.ShowMessage })
}

function _getColorPresentations(model: Model, range: Monaco.IRange, color: Color) {
    return getColorPresentations(
        compileToInterCode(model),
        {
            end: {
                line: range.endLineNumber - 1,
                character: range.endColumn - 1
            },
            start: {
                line: range.startLineNumber - 1,
                character: range.startColumn - 1
            }
        },
        color
    )
}

// 将模板中引用的相对路径解析为虚拟文件系统中的绝对路径
function _resolveFilePath(cr: { filePath: string }, path: string) {
    return PATH_IMPLEMENTATION.resolve(PATH_IMPLEMENTATION.dir(cr.filePath), path)
}
