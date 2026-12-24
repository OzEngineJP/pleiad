/** Named host operations shared by the file, image and folder upload flows. */
export function createAttachmentOperations(request) {
  return {
    // target は読むホスト（{ hostId } か { sessionId }）。無ければこの画面を配ったホスト。WSL の会話は WSL のファイルを並べる
    listFiles: (path, target = {}) => request('listDirs', { path, files: true, ...target }),
    startAttachment: args => request('attachStart', args),
    cancelAttachment: uploadId => request('attachCancel', { uploadId }),
    writeAttachment: args => request('attachChunk', args),
    finishAttachment: uploadId => request('attachFinish', { uploadId }),
    checkFolder: args => request('uploadCheck', args),
    startFolder: args => request('uploadStart', args),
    cancelFolder: uploadId => request('uploadCancel', { uploadId }),
    writeFolder: args => request('uploadChunk', args),
    finishFolder: uploadId => request('uploadFinish', { uploadId }),
    importImage: args => request('attachImport', args),
    cancelImageImport: importId => request('attachImportCancel', { importId }),
  };
}
