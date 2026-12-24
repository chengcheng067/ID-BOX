# ID BOX · SketchUp 插件 —— lib/project_usage.rb（F04 词表侧车：项目级已用事实记录）
#
# 加载顺序（docs/76 §3.5:173）：序 9，在 usage_log（序 8）之后 ——
#   - core   ：Support / PLUGIN_VERSION
#   - paths  ：Paths.export_root / Paths.within_root? / Paths.normalize_slashes
#   - usage_log：UsageLog.asset_id_of（复用 assetId 字符白名单）
#   ⚠️ 本文件**不**依赖 loader / exporter / panel_*；loader.rb 在运行期（插入成功后）
#      用 `defined?(ProjectUsage)` 守卫调用 `record_insert(record, model, manifest)`。
#
# ── 干什么 ────────────────────────────────────────────────────────────────
# 用户双击插入一个已入库模型时，除既有全局计数通道（usage_log.rb 零改）之外，
# 本模块在**该模型文件夹内**追加一份固定名侧车 `.idbox-used.json`，记录
# 「哪个已登记项目、哪个 .skp 建模文件用过我」。契约与
# `src/shared/usedVocabulary.ts` 的 `parseUsedVocabulary` 逐字一致（必填 6 字段）：
#   {
#     "apiVersion": 1, "sidecar": "idbox-used-v1",
#     "assetId": "<index.json UUID>", "updatedAt": "<ISO8601+08:00>",
#     "records": [{
#       "projectFolder": "<归一化归属项目文件夹绝对路径>",
#       "skpIdentity": "path:<sha256(归一化 .skp 绝对路径)>",
#       "skpFingerprint": "sha256:<sha256(.skp 文件字节)>",
#       "assetId": "<同上>", "at": "<首次使用时间 ISO8601+08:00>",
#       "pluginVersion": "<PLUGIN_VERSION>"
#     }]
#   }
#
# ── 写盘边界唯一授权例外（docs/75 §2 F04:187、docs/76 §5.1:329-333）─────────
# 相对 usage_log.rb:30-35 与 paths.rb:10-18 的铁律，用户明确授权**唯一例外**：
# 只准在已入库模型文件夹内写 `.idbox-used.json` 这一个固定名侧车；
#   - 目标目录 = manifest['libraryRoot'] + record['relFolder']，必须过
#     `Paths.within_root?(library_root, folder)`；
#   - 不接受任何外部路径片段，文件名是常量 USED_SIDECAR_NAME；
#   - assetId 只作 JSON 值并过 UsageLog.asset_id_of 白名单；
#   - 原子写 `.idbox-used.json.tmp` → `File.rename`，并发重试 8 次；
#   - 不动模型本体、不动 index.json、不动目录结构；失败静默返回 false，绝不打断插入。
#
# ── 唯一性与归属防重（docs/76 §5.1:323-327）────────────────────────────────
#   - skpIdentity = 'path:' + sha256(归一化 .skp 绝对路径)
#   - skpFingerprint = 'sha256:' + sha256(.skp 文件字节)（path+mtime+size 内存缓存）
#   - 查当前侧车与只读 idbox_skp_attribution.json，若已归属不同 projectFolder → 拒写；
#   - (skpIdentity, assetId) 已存在 → 幂等跳过，同一 .skp 插 10 次也只有一条。
#
# 失败语义：record_insert 恒返回 Boolean、**永不抛**；未登记项目/未保存模型时只用
# `Sketchup.set_status_text` 非阻塞轻提示一次（会话内一次，不弹 messagebox）。
#
# 兼容性：Ruby 2.7 写法（禁 Hash#except / endless method / => 右赋值 / pattern matching）；
# 只用 stdlib json / digest（main.rb 白名单已含），无全局变量。

require 'digest'

module IDBoxPanel
  module ProjectUsage
    module_function

    API_VERSION = 1
    SIDECAR_MARKER = 'idbox-used-v1'.freeze
    USED_SIDECAR_NAME = '.idbox-used.json'.freeze
    TMP_SUFFIX = '.tmp'.freeze
    PROJECT_FOLDERS_FILE = 'idbox_project_folders.json'.freeze
    ATTRIBUTION_FILE = 'idbox_skp_attribution.json'.freeze
    ATOMIC_TRIES = 8
    SIDECAR_MAX_BYTES = 1024 * 1024
    PLUGIN_VERSION_FALLBACK = '1.5.0'.freeze

    # path+mtime+size → skpFingerprint 内存缓存（避免每插必算 SHA256）
    @fingerprint_cache = {}
    @hint_shown = false

    # 唯一 public 入口：插入成功后调用；任何失败静默返回 false
    def record_insert(record, model, manifest)
      return false unless record.is_a?(Hash)
      return false unless manifest.is_a?(Hash)

      asset_id = UsageLog.asset_id_of(record)
      return false if asset_id.empty?

      skp_path = active_skp_path(model)
      if skp_path.empty?
        hint_once('ID BOX：未保存的建模文件不计入项目已用')
        return false
      end
      project_folder = resolve_project_folder(skp_path)
      if project_folder.empty?
        hint_once('ID BOX：当前 .skp 不在已登记的项目文件夹内，本次不计入项目已用')
        return false
      end

      folder = asset_folder(record, manifest)
      return false if folder.empty?
      identity = skp_identity(skp_path)
      fingerprint = skp_fingerprint(skp_path)
      return false if identity.empty? || fingerprint.empty?
      return false if conflicting_attribution?(identity, fingerprint, project_folder)

      sidecar_path = File.join(folder, USED_SIDECAR_NAME)
      doc = read_sidecar(sidecar_path, asset_id)
      return false if doc.nil?
      # 当前侧车也做一道归属冲突检查：主程序尚未写回 idbox_skp_attribution.json 时，
      # 另存/复制出字节一致的 .skp 到另一个项目也不能挂上第二个项目
      return false if sidecar_conflict?(doc, identity, fingerprint, project_folder)
      return true if has_record?(doc, identity, asset_id)

      now = timestamp
      entry = {
        'projectFolder' => project_folder,
        'skpIdentity' => identity,
        'skpFingerprint' => fingerprint,
        'assetId' => asset_id,
        'at' => now,
        'pluginVersion' => plugin_version
      }
      doc['records'] << entry
      doc['updatedAt'] = now
      write_sidecar(folder, JSON.generate(doc))
    rescue StandardError
      # 统计是附属行为，任何异常都不打断插入
      false
    end

    # 归一化路径：File.expand_path → 反斜杠转 / → Windows 小写
    def normalize_path(path_value)
      text = Support.text(path_value).strip
      return '' if text.empty?
      expanded = File.expand_path(text)
      normalized = Paths.normalize_slashes(expanded)
      Paths.windows? ? normalized.downcase : normalized
    rescue StandardError
      ''
    end

    # 读 %APPDATA%\idbox_export\idbox_project_folders.json（主程序原子镜像），
    # 用 Paths.within_root? 逐条比对，多个嵌套命中时取**最长匹配根**。
    # 文件缺失 / 损坏 / 空数组 ⇒ ''（deny-by-default）。
    def resolve_project_folder(skp_path)
      norm_skp = normalize_path(skp_path)
      return '' if norm_skp.empty?

      raw = read_json_file(registry_file_path(PROJECT_FOLDERS_FILE))
      return '' unless raw.is_a?(Hash) && raw['apiVersion'] == API_VERSION
      folders = raw['folders']
      return '' unless folders.is_a?(Array) && !folders.empty?

      best_root = ''
      best_folder = ''
      folders.each do |item|
        next unless item.is_a?(Hash)
        root = Support.text(item['absPath']).strip
        next if root.empty?
        next unless Paths.within_root?(root, skp_path)
        norm_root = normalize_path(root)
        next if norm_root.empty? || best_root.length >= norm_root.length
        best_root = norm_root
        # 落盘保留镜像里原始的绝对路径形态（归一化分隔符，仅用于展示/归属比对）
        best_folder = Paths.normalize_slashes(File.expand_path(root))
      end
      best_folder
    rescue StandardError
      ''
    end

    def skp_identity(skp_path)
      norm = normalize_path(skp_path)
      norm.empty? ? '' : ('path:' + Digest::SHA256.hexdigest(norm))
    rescue StandardError
      ''
    end

    # sha256(.skp 文件字节) + (path, mtime, size) 缓存
    def skp_fingerprint(skp_path)
      return '' unless File.file?(skp_path)
      stat = File.stat(skp_path)
      key = [skp_path, stat.mtime.to_f, stat.size]
      cached = @fingerprint_cache[key]
      return cached if cached.is_a?(String) && !cached.empty?
      digest = 'sha256:' + Digest::SHA256.file(skp_path).hexdigest
      @fingerprint_cache.clear if @fingerprint_cache.size > 32
      @fingerprint_cache[key] = digest
      digest
    rescue StandardError
      ''
    end

    # 目标目录 = manifest['libraryRoot'] + record['relFolder']，过 within_root? 且必须已存在
    def asset_folder(record, manifest)
      library_root = Support.text(manifest['libraryRoot']).strip
      return '' if library_root.empty?
      rel = Support.text(record['relFolder']).strip
      return '' if rel.empty?
      folder = File.join(library_root, rel)
      return '' unless Paths.within_root?(library_root, folder)
      return '' unless File.directory?(folder)
      folder
    rescue StandardError
      ''
    end

    # 读取当前侧车；不存在 → 用 asset_id 建初始文档；损坏 / assetId 串档 → nil（拒写）
    def read_sidecar(sidecar_path, asset_id)
      if File.file?(sidecar_path)
        st = File.stat(sidecar_path)
        return nil if st.size > SIDECAR_MAX_BYTES
        raw = read_json_file(sidecar_path)
        return nil unless valid_vocabulary?(raw, asset_id)
        return raw
      end
      {
        'apiVersion' => API_VERSION,
        'sidecar' => SIDECAR_MARKER,
        'assetId' => asset_id,
        'updatedAt' => timestamp,
        'records' => []
      }
    rescue StandardError
      nil
    end

    def valid_vocabulary?(doc, asset_id)
      return false unless doc.is_a?(Hash)
      return false unless doc['apiVersion'] == API_VERSION
      return false unless doc['sidecar'] == SIDECAR_MARKER
      return false unless Support.text(doc['assetId']) == asset_id
      doc['records'].is_a?(Array)
    end

    # 当前侧车的归属冲突判据：同 skpIdentity 或同 skpFingerprint 已属不同项目 ⇒ 拒写
    def sidecar_conflict?(doc, identity, fingerprint, project_folder)
      target = normalize_path(project_folder)
      (doc['records'] || []).any? do |r|
        next false unless r.is_a?(Hash)
        same_id = r['skpIdentity'] == identity
        same_fp = !fingerprint.empty? && r['skpFingerprint'] == fingerprint
        next false unless same_id || same_fp
        normalize_path(r['projectFolder']) != target
      end
    rescue StandardError
      false
    end

    def has_record?(doc, identity, asset_id)
      doc['records'].any? do |r|
        r.is_a?(Hash) && r['skpIdentity'] == identity && r['assetId'] == asset_id
      end
    end

    # 读主程序下发的只读归属表：已归属不同 projectFolder ⇒ 拒绝写入（防另存/复制双挂）
    def conflicting_attribution?(identity, fingerprint, project_folder)
      raw = read_json_file(registry_file_path(ATTRIBUTION_FILE))
      return false unless raw.is_a?(Hash) && raw['apiVersion'] == API_VERSION
      entries = raw['entries']
      return false unless entries.is_a?(Array)
      target = normalize_path(project_folder)
      entries.any? do |e|
        next false unless e.is_a?(Hash)
        same_id = e['skpIdentity'] == identity
        same_fp = !fingerprint.empty? && e['skpFingerprint'] == fingerprint
        next false unless same_id || same_fp
        normalize_path(e['projectFolder']) != target
      end
    rescue StandardError
      false
    end

    # 原子写 `.idbox-used.json.tmp` → `File.rename`，撞名重试 8 次；失败删 tmp、静默 false
    def write_sidecar(folder, json)
      return false if json.to_s.empty?
      final_path = File.join(folder, USED_SIDECAR_NAME)
      tmp_path = final_path + TMP_SUFFIX
      attempt = 0
      while attempt < ATOMIC_TRIES
        attempt += 1
        written = begin
          File.open(tmp_path, 'wb') { |file| file.write(json) }
          File.file?(tmp_path) && File.size(tmp_path) > 0
        rescue StandardError
          false
        end
        unless written
          remove_file(tmp_path)
          next
        end
        begin
          File.rename(tmp_path, final_path)
          return File.file?(final_path)
        rescue StandardError
          remove_file(tmp_path)
        end
      end
      false
    rescue StandardError
      remove_file(tmp_path)
      false
    end

    def registry_file_path(file_name)
      root = Paths.export_root
      root.empty? ? '' : File.join(root, file_name)
    end

    def read_json_file(path_value)
      return nil if Support.text(path_value).strip.empty?
      return nil unless File.file?(path_value)
      JSON.parse(File.read(path_value, encoding: 'UTF-8'))
    rescue StandardError
      nil
    end

    def remove_file(path_value)
      text = Support.text(path_value)
      return false if text.strip.empty?
      return false unless File.file?(text)
      File.delete(text)
      true
    rescue StandardError
      false
    end

    def active_skp_path(model)
      return '' if model.nil?
      path_value = begin
        model.path
      rescue StandardError
        ''
      end
      Support.text(path_value).strip
    end

    def timestamp
      Time.now.strftime('%Y-%m-%dT%H:%M:%S%:z')
    rescue StandardError
      ''
    end

    def plugin_version
      defined?(PLUGIN_VERSION) ? Support.text(PLUGIN_VERSION) : PLUGIN_VERSION_FALLBACK
    end

    # 本次 SketchUp 会话内轻提示一次（非阻塞 status_text，绝不弹 messagebox）
    def hint_once(message)
      return if @hint_shown
      @hint_shown = true
      begin
        if Sketchup.respond_to?(:set_status_text)
          Sketchup.set_status_text(message)
        elsif Sketchup.respond_to?(:status_text=)
          Sketchup.status_text = message
        end
      rescue StandardError
        nil
      end
    end
  end
end
