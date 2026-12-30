<template>
  <div class="package-page">
    <DefineActions v-slot="{ row, compact }">
      <div class="holding-actions">
        <el-button :size="compact ? 'small' : 'default'" type="primary" :disabled="!canRedeem(row)" :loading="busyId === row.id" @click="redeem(row)">扣次</el-button>
        <el-button v-if="canManage" :link="compact" @click="openAudits(row)">审计</el-button>
        <el-dropdown v-if="canManage" trigger="click">
          <el-button :link="compact">{{ compact ? '更多' : '更多操作' }}</el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="!isClosed(row)" @click="toggleStatus(row)">{{ row.status === 'ACTIVE' ? '暂停' : '恢复' }}</el-dropdown-item>
              <el-dropdown-item v-if="canCloseout(row)" @click="openCloseout(row, 'REFUND')">退款</el-dropdown-item>
              <el-dropdown-item v-if="canCloseout(row)" @click="openCloseout(row, 'VOID')">作废</el-dropdown-item>
              <el-dropdown-item v-if="isClosed(row)" @click="removeHolding(row)">删除</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </DefineActions>
    <div class="page-heading">
      <h2>套餐次卡</h2>
      <el-button v-if="canManage && section === 'holdings'" type="primary" :icon="Plus" @click="openPurchase">办理套餐</el-button>
      <el-button v-if="canManage && section === 'plans'" type="primary" :icon="Plus" @click="openPlan()">新建套餐</el-button>
    </div>
    <nav v-if="canViewRecords" class="package-tabs" aria-label="套餐分区">
      <button v-for="tab in tabs" :key="tab.id" :aria-label="tab.label" :aria-pressed="section === tab.id" @click="section = tab.id">
        {{ tab.label }}<small v-if="tab.count != null">{{ tab.count }}</small>
      </button>
    </nav>

    <section v-if="section === 'plans' && canManage" class="plan-management" v-loading="loading">
      <div class="toolbar">
        <el-input v-model="planKeyword" clearable :prefix-icon="Search" placeholder="搜索套餐模板或项目" class="holdings-search" />
        <div class="toolbar-actions">
          <el-select v-model="planFilter" aria-label="模板状态" style="width: 120px">
            <el-option label="全部状态" value="all" /><el-option label="启用" value="active" /><el-option label="停用" value="inactive" />
          </el-select>
          <el-button @click="loadAll">刷新</el-button>
        </div>
      </div>
      <div class="list-surface">
        <div class="plan-row plan-header"><span>套餐模板 / 项目</span><span>次数</span><span>有效期</span><span>售价</span><span>状态</span><span>操作</span></div>
        <el-empty v-if="!filteredPlans.length" description="暂无符合条件的模板" :image-size="60" />
        <article v-for="row in pagePlans" :key="row.id" class="plan-row">
          <div class="plan-title"><strong>{{ row.name }}</strong><small>{{ row.service?.name || '—' }}</small></div>
          <span class="plan-uses">{{ row.totalUses }} 次</span>
          <span class="plan-time">{{ row.validDays ? row.validDays + ' 天' : '长期有效' }}</span>
          <strong class="plan-price">¥{{ row.price }}</strong>
          <div class="plan-state"><el-tag :type="row.active ? 'success' : 'info'" size="small">{{ row.active ? '启用' : '停用' }}</el-tag></div>
          <div class="plan-actions">
            <el-button link type="primary" @click="openPlan(row)">编辑</el-button>
            <el-button link type="danger" @click="removePlan(row)">删除</el-button>
          </div>
        </article>
      </div>
      <small>编辑模板不会改变已售次卡权益。</small>
    </section>

    <InactivityRanking v-if="canViewRecords && section === 'ranking'" ref="inactivityRanking" />

    <section v-if="section === 'holdings'">
      <div class="toolbar holdings-toolbar">
        <el-input v-model="keyword" :prefix-icon="Search" clearable placeholder="搜索顾客、手机号或套餐" class="holdings-search" />
        <div class="toolbar-actions">
          <el-button :aria-expanded="showSummary" @click="showSummary = !showSummary">{{ showSummary ? '收起概览' : '套餐概览' }}</el-button>
          <el-button @click="loadAll">刷新</el-button>
          <el-button v-if="canViewRecords" @click="openServiceRecords">服务记录</el-button>
        </div>
      </div>

      <div v-if="showSummary" class="overview">
        <div v-if="userStore.userRole !== 'CASHIER'" class="summary-grid">
          <el-card shadow="never"><span>已售套餐</span><strong>{{ summary.holdingCount || 0 }}</strong></el-card>
          <el-card shadow="never"><span>套餐实收</span><strong>¥{{ summary.paidAmount || '0.00' }}</strong></el-card>
          <el-card shadow="never"><span>已核销次数</span><strong>{{ summary.redeemedUses || 0 }}</strong></el-card>
          <el-card shadow="never"><span>销售套餐剩余</span><strong>{{ summary.remainingUses || 0 }}</strong></el-card>
          <el-card v-if="summary.openingHoldingCount" shadow="never"><span>期初权益</span><strong>{{ summary.openingHoldingCount }} 份 / {{ summary.openingRemainingUses }} 次</strong></el-card>
        </div>
        <p class="muted">套餐收入使用独立台账，未合并原收银报表。购买时记一次收款，扣次不重复记收入。退款或作废只变更状态并留痕，保留套餐与历史扣次。</p>
      </div>
      <el-table class="holdings-table list-surface" :data="pageHoldings" v-loading="loading" row-key="id" @expand-change="onHoldingExpand">
        <el-table-column type="expand">
          <template #default="scope">
            <div class="usage-panel">
              <div class="usage-title">使用记录</div>
              <el-empty v-if="!scope.row.usages?.length" description="还没有扣次记录" :image-size="64" />
              <el-timeline v-else>
                <el-timeline-item
                  v-for="usage in scope.row.usages"
                  :key="usage.id"
                  :timestamp="formatDate(usage.usedAt)"
                  :type="usage.reversedAt ? 'info' : 'success'"
                >
                  <div>
                    扣 {{ usage.quantity ?? 1 }} 次 · 美容师 {{ usage.staffName || '历史记录未标注' }} · 操作人 {{ usage.usedByName }}
                    <el-tag v-if="usage.reversedAt" type="info" size="small">已撤销</el-tag>
                  </div>
                  <small v-if="usage.note">备注：{{ usage.note }}</small>
                  <small v-if="usage.reversedAt">撤销原因：{{ usage.reverseReason }}（{{ usage.reversedByName }}）</small>
                  <el-button
                    v-if="canManage && !usage.reversedAt"
                    link type="danger" size="small"
                    @click="reverseUsage(usage)"
                  >撤销本次扣次</el-button>
                </el-timeline-item>
              </el-timeline>

              <div v-if="canManage" class="audit-panel" v-loading="auditLoading[scope.row.id]">
                <div class="usage-title">退款 / 作废审计记录</div>
                <div v-if="auditErrors[scope.row.id]">
                  <el-alert :title="auditErrors[scope.row.id]" type="warning" :closable="false" />
                  <el-button link @click="loadAudit(scope.row.id, true)">重新加载</el-button>
                </div>
                <el-empty v-else-if="!auditMap[scope.row.id]?.length" :description="auditLoading[scope.row.id] ? '正在加载审计记录' : '暂无退款或作废记录'" :image-size="56" />
                <el-table v-else :data="auditMap[scope.row.id]" size="small" border>
                  <el-table-column label="时间" width="165">
                    <template #default="{ row }">{{ formatDate(row.occurredAt) }}</template>
                  </el-table-column>
                  <el-table-column label="动作" width="80">
                    <template #default="{ row }">{{ row.action === 'REFUND' ? '退款' : '作废' }}</template>
                  </el-table-column>
                  <el-table-column label="退款金额" width="105">
                    <template #default="{ row }">¥{{ row.refundAmount }}</template>
                  </el-table-column>
                  <el-table-column label="剩余次数" width="105">
                    <template #default="{ row }">{{ row.remainingUsesBefore }} → {{ row.remainingUsesAfter }}</template>
                  </el-table-column>
                  <el-table-column label="前置状态" width="95">
                    <template #default="{ row }">{{ row.prevStatus }}</template>
                  </el-table-column>
                  <el-table-column label="原因" min-width="150">
                    <template #default="{ row }">{{ row.reason }}</template>
                  </el-table-column>
                  <el-table-column label="审批人" width="110">
                    <template #default="{ row }">{{ row.approvedBy }}</template>
                  </el-table-column>
                  <el-table-column label="操作人" width="110">
                    <template #default="{ row }">{{ row.operatorName }}</template>
                  </el-table-column>
                </el-table>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="顾客" min-width="130">
          <template #default="scope">
            <strong>{{ scope.row.member.name }}</strong>
            <div class="muted">{{ scope.row.member.phone || '手机号未填写' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="套餐 / 项目" min-width="145">
          <template #default="scope">{{ scope.row.planName }} <el-tag v-if="scope.row.source === 'OPENING'" size="small" type="warning">期初权益</el-tag>
            <small>{{ scope.row.serviceNameSnapshot || scope.row.plan?.service?.name || '—' }}</small>
          </template>
        </el-table-column>
        <el-table-column label="剩余 / 总次" width="110">
          <template #default="scope"><strong>{{ scope.row.remainingUses }}</strong> / {{ scope.row.totalUses }}</template>
        </el-table-column>
        <el-table-column label="实收" width="102">
          <template #default="scope">¥{{ scope.row.paidAmount }}</template>
        </el-table-column>
        <el-table-column label="有效期" width="134">
          <template #default="scope">{{ scope.row.expiresAt ? formatDate(scope.row.expiresAt, true) : '长期有效' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="95">
          <template #default="scope">
            <el-tag :type="statusType(scope.row)">{{ statusText(scope.row) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" :width="canManage ? 180 : 84">
          <template #default="scope">
            <HoldingActions :row="scope.row" :compact="true" />
          </template>
        </el-table-column>
      </el-table>

      <div class="holdings-cards" v-loading="loading">
        <el-empty v-if="!filteredHoldings.length" description="暂无套餐" :image-size="50" />
        <article v-for="row in pageHoldings" :key="row.id" class="holding-card">
          <div class="holding-head"><strong>{{ row.member?.name }}</strong><el-tag :type="statusType(row)">{{ statusText(row) }}</el-tag></div>
          <div>{{ row.planName }} · {{ row.serviceNameSnapshot || row.plan?.service?.name || '—' }}</div>
          <div class="muted">{{ row.member?.phone || '手机号未填写' }} · 剩余 {{ row.remainingUses }} / {{ row.totalUses }} 次</div>
          <div class="muted">实收 ¥{{ row.paidAmount }} · {{ row.expiresAt ? formatDate(row.expiresAt, true) + ' 到期' : '长期有效' }}<span v-if="row.source === 'OPENING'"> · 期初权益</span></div>
          <details v-if="row.usages?.length" class="usage-mobile">
            <summary>使用记录 · {{ row.usages.length }}</summary>
            <div v-for="usage in row.usages" :key="usage.id">
              <small>{{ formatDate(usage.usedAt) }} · 扣 {{ usage.quantity ?? 1 }} 次 · {{ usage.staffName || '未标注美容师' }} · 操作人 {{ usage.usedByName }}</small>
              <small v-if="usage.note">{{ usage.note }}</small>
              <small v-if="usage.reversedAt">已撤销 · {{ usage.reverseReason }}（{{ usage.reversedByName }}）</small>
              <el-button v-else-if="canManage" link type="danger" @click="reverseUsage(usage)">撤销本次扣次</el-button>
            </div>
          </details>
          <HoldingActions :row="row" :compact="false" />
        </article>
      </div>

    </section>
    <div v-if="section !== 'ranking' && listCount" class="list-footer">
      <span>共 {{ listCount }} {{ section === 'plans' ? '个模板' : '份套餐' }}</span>
      <el-pagination v-if="listCount > pageSize" :key="section" v-model:current-page="pages[section]" :page-size="pageSize"
        size="small" :pager-count="5" layout="prev, pager, next" :total="listCount" />
    </div>

    <el-dialog v-model="recordsDialog" title="服务记录" width="min(900px, 96vw)">
      <div class="toolbar">
        <el-date-picker v-model="recordFilters.date" type="date" value-format="YYYY-MM-DD" placeholder="按日期" clearable />
        <el-select v-model="recordFilters.staffId" clearable placeholder="按美容师" style="width: 160px">
          <el-option v-for="person in staffList" :key="person.id" :label="person.name" :value="person.id" />
        </el-select>
        <el-button type="primary" @click="loadServiceRecords">查询</el-button>
      </div>
      <el-table class="records-table" :data="serviceRecords" v-loading="recordsLoading">
        <el-table-column label="日期" min-width="150"><template #default="{ row }">{{ formatDate(row.usedAt) }}</template></el-table-column>
        <el-table-column label="客户" min-width="100"><template #default="{ row }">{{ row.holding.member?.name }}</template></el-table-column>
        <el-table-column label="项目" min-width="100"><template #default="{ row }">{{ row.holding.serviceNameSnapshot || row.holding.plan?.service?.name || row.holding.planName }}</template></el-table-column>
        <el-table-column label="美容师" min-width="100"><template #default="{ row }">{{ row.staffName || '历史记录未标注' }}</template></el-table-column>
        <el-table-column label="本次扣次" width="90"><template #default="{ row }">{{ row.quantity ?? 1 }} 次</template></el-table-column>
        <el-table-column label="剩余次数" min-width="90"><template #default="{ row }">{{ row.remainingAfter ?? '—' }}</template></el-table-column>
        <el-table-column label="状态" width="80"><template #default="{ row }">{{ row.reversedAt ? '已撤销' : '有效' }}</template></el-table-column>
      </el-table>
      <div class="records-cards" v-loading="recordsLoading">
        <el-empty v-if="!serviceRecords.length" description="暂无服务记录" :image-size="50" />
        <article v-for="row in serviceRecords" :key="row.id" class="record-card">
          <div><strong>{{ row.holding.member?.name }}</strong><span>{{ row.reversedAt ? '已撤销' : '有效' }}</span></div>
          <div>{{ row.holding.serviceNameSnapshot || row.holding.plan?.service?.name || row.holding.planName }}</div>
          <div class="muted">{{ formatDate(row.usedAt) }} · {{ row.staffName || '历史记录未标注' }}</div>
          <div>本次扣 {{ row.quantity ?? 1 }} 次 · 剩余 {{ row.remainingAfter ?? '—' }} 次</div>
        </article>
      </div>
    </el-dialog>
    <el-dialog v-model="redeemDialog" title="确认扣次" width="min(480px, 95vw)" :close-on-click-modal="false">
      <el-form label-position="top">
        <p>{{ redeemTarget?.member?.name || '待确认扣次' }} · {{ redeemTarget?.serviceNameSnapshot || redeemTarget?.planName }}</p>
        <el-form-item label="本次扣次数量" required>
          <el-input-number v-model="redeemForm.quantity" :min="1" :max="redeemForm.locked ? undefined : redeemTarget?.remainingUses" :step="1" step-strictly :disabled="!!redeemForm.locked" aria-label="本次扣次数量" />
        </el-form-item>
        <p v-if="!redeemForm.locked" class="muted">当前剩余 {{ redeemTarget?.remainingUses }} 次，确认后剩余 {{ Math.max(0, (redeemTarget?.remainingUses || 0) - (redeemForm.quantity || 0)) }} 次</p>
        <el-alert v-else type="warning" :closable="false" title="上次结果待确认，数量和美容师已锁定，请用原请求重试。" />
        <el-form-item label="美容师" required>
          <el-select v-model="redeemForm.staffId" placeholder="请选择美容师" style="width:100%" :disabled="!!redeemForm.locked">
            <el-option v-for="person in staffList" :key="person.id" :label="person.name" :value="person.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="redeemForm.note" :disabled="!!redeemForm.locked" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="redeemDialog=false">关闭</el-button><el-button type="primary" :loading="!!busyId" @click="submitRedeem">确认扣次</el-button></template>
    </el-dialog>
    <el-dialog v-model="planDialog" :title="editingPlan ? '编辑套餐模板' : '新建套餐模板'" width="min(480px, 95vw)">
      <el-form :model="planForm" label-width="90px">
        <el-form-item label="套餐名称" required><el-input v-model="planForm.name" placeholder="例如：大白肌3次体验" /></el-form-item>
        <el-form-item label="护理项目" required>
          <el-select v-model="planForm.serviceId" style="width:100%" placeholder="选择项目">
            <el-option v-for="item in services" :key="item.id" :label="item.name" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="可用次数" required><el-input-number v-model="planForm.totalUses" :min="1" :max="1000" /></el-form-item>
        <el-form-item label="售价" required><el-input v-model="planForm.price" prefix-icon="Money" /></el-form-item>
        <el-form-item v-if="!editingPlan" label="有效天数"><el-input-number v-model="planForm.validDays" :min="1" :max="3650" placeholder="留空为长期" /></el-form-item>
        <el-form-item v-if="editingPlan" label="启用状态"><el-switch v-model="planForm.active" active-text="启用" inactive-text="停用" /></el-form-item>
      </el-form>
      <el-alert v-if="editingPlan" type="info" :closable="false" title="修改只影响后续办理，已售次卡的权益保持不变。" />
      <template #footer><el-button @click="planDialog=false">取消</el-button><el-button type="primary" :loading="saving" @click="savePlan">保存</el-button></template>
    </el-dialog>

    <el-dialog v-model="purchaseDialog" title="为顾客办理套餐" width="500px">
      <el-form :model="purchaseForm" label-width="90px">
        <el-form-item label="顾客" required>
          <el-select v-model="purchaseForm.memberId" filterable style="width:100%" placeholder="按姓名或手机号搜索">
            <el-option v-for="item in members" :key="item.id" :label="`${item.name} · ${item.phone || '手机号未填写'}`" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="套餐" required>
          <el-select v-model="purchaseForm.planId" style="width:100%" @change="applyPlanPrice">
            <el-option v-for="item in activePlans" :key="item.id" :label="`${item.name} · ${item.totalUses}次 · ¥${item.price}`" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="实际收款" required><el-input v-model="purchaseForm.paidAmount" /></el-form-item>
        <el-form-item label="支付方式" required>
          <el-select v-model="purchaseForm.paymentMethod" style="width:100%">
            <el-option v-for="item in paymentOptions" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
      </el-form>
      <el-alert type="info" :closable="false" title="请只在这里记录套餐收款，不要再到普通收银页重复开单。" />
      <template #footer><el-button @click="closePurchase">取消</el-button><el-button type="primary" :loading="saving" @click="savePurchase">确认办理</el-button></template>
    </el-dialog>

    <el-dialog
      v-model="closeoutDialog"
      :title="closeoutForm.action === 'REFUND' ? '套餐退款' : '套餐作废'"
      width="540px"
    >
      <el-form :model="closeoutForm" label-width="120px">
        <el-form-item label="套餐 / 顾客">
          <span>{{ closeoutTarget?.planName }} · {{ closeoutTarget?.member?.name || '-' }}</span>
        </el-form-item>
        <el-form-item label="实收 / 剩余次数">
          <span>¥{{ closeoutTarget?.paidAmount }} · {{ closeoutTarget?.remainingUses }} / {{ closeoutTarget?.totalUses }} 次</span>
        </el-form-item>
        <el-form-item v-if="closeoutForm.action === 'REFUND'" label="退款金额" required>
          <el-input v-model="closeoutForm.refundAmount" placeholder="按剩余次数比例计算上限，累计不超过实收" />
        </el-form-item>
        <el-form-item v-else label="退款金额">
          <span>0.00（作废无退款金额）</span>
        </el-form-item>
        <el-form-item label="剩余次数处理">
          <span>剩余次数归零，状态置「{{ closeoutForm.action === 'REFUND' ? '已退款' : '已作废' }}」，不可再扣次；历史扣次保留</span>
        </el-form-item>
        <el-form-item label="原因" required>
          <el-input v-model="closeoutForm.reason" type="textarea" :rows="2" maxlength="500" show-word-limit placeholder="必填" />
        </el-form-item>
        <el-form-item label="审批人" required>
          <el-input v-model="closeoutForm.approvedBy" maxlength="191" placeholder="必填：审批人标识 / 姓名" />
        </el-form-item>
        <el-form-item label="时间"><span>由系统自动记录</span></el-form-item>
      </el-form>
      <el-alert
        type="info" :closable="false"
        title="仅变更套餐状态并写入审计，不删除套餐与历史扣次，不写入旧收银流水；退款在报表以「套餐退款」分列。"
      />
      <template #footer>
        <el-button @click="closeoutDialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveCloseout">
          确认{{ closeoutForm.action === 'REFUND' ? '退款' : '作废' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="auditDialog" title="套餐退款 / 作废审计记录" width="min(860px, 96vw)">
      <div v-loading="auditLoading[auditTarget?.id]">
      <div v-if="auditErrors[auditTarget?.id]">
        <el-alert :title="auditErrors[auditTarget.id]" type="warning" :closable="false" />
        <el-button link @click="loadAudit(auditTarget.id, true)">重新加载</el-button>
      </div>
      <el-empty v-else-if="!currentAudits.length" :description="auditLoading[auditTarget?.id] ? '正在加载审计记录' : '暂无退款或作废记录'" :image-size="72" />
      <el-table v-else :data="currentAudits" size="small" border>
        <el-table-column label="时间" width="165">
          <template #default="{ row }">{{ formatDate(row.occurredAt) }}</template>
        </el-table-column>
        <el-table-column label="动作" width="80">
          <template #default="{ row }">{{ row.action === 'REFUND' ? '退款' : '作废' }}</template>
        </el-table-column>
        <el-table-column label="退款金额" width="105">
          <template #default="{ row }">¥{{ row.refundAmount }}</template>
        </el-table-column>
        <el-table-column label="剩余次数" width="105">
          <template #default="{ row }">{{ row.remainingUsesBefore }} → {{ row.remainingUsesAfter }}</template>
        </el-table-column>
        <el-table-column label="前置状态" width="95">
          <template #default="{ row }">{{ row.prevStatus }}</template>
        </el-table-column>
        <el-table-column label="原因" min-width="150">
          <template #default="{ row }">{{ row.reason }}</template>
        </el-table-column>
        <el-table-column label="审批人" width="110">
          <template #default="{ row }">{{ row.approvedBy }}</template>
        </el-table-column>
        <el-table-column label="操作人" width="110">
          <template #default="{ row }">{{ row.operatorName }}</template>
        </el-table-column>
      </el-table>
      </div>
    </el-dialog>
  </div>
</template>

<script setup>
import { createReusableTemplate } from '@vueuse/core';
import { Plus, Search } from '@element-plus/icons-vue';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useUserStore } from '@/stores/user';
import { getMembers } from '@/api/member.js';
import { getStaffList } from '@/api/staff.js';
import {
  createPackagePlan, updatePackagePlan, getPackageHoldings, getPackagePlans, getPackageServices,
  getPackageSummary, purchasePackage, redeemPackage, reversePackageUsage, setPackageStatus,
  refundPackage, voidPackage, getPackageAudits, getServiceRecords, deletePackageHolding, deletePackagePlan,
} from '@/api/package.js';
import InactivityRanking from '@/components/InactivityRanking.vue';
import { validatePackagePlan, validRedeemQuantity, definitiveRedeemRejection } from '@/utils/packageUpgrade.js';
import { createLazyAuditLoader } from '@/utils/lazyAudit.js';

const [DefineActions, HoldingActions] = createReusableTemplate();
const userStore = useUserStore();
const canManage = computed(() => userStore.userRole === 'ADMIN');
const canViewRecords = computed(() => ['ADMIN', 'MANAGER'].includes(userStore.userRole));
const loading = ref(false);
const saving = ref(false);
const busyId = ref('');
const keyword = ref('');
const inactivityRanking = ref(null);
const holdings = ref([]);
const plans = ref([]);
const services = ref([]);
const members = ref([]);
const staffList = ref([]);
const redeemDialog = ref(false);
const redeemTarget = ref(null);
const redeemForm = reactive({ staffId: '', quantity: 1, note: '', requestKey: '', locked: false });
const pendingRedeemKey = 'm77-pending-package-redeem';
const recordsDialog = ref(false);
const recordsLoading = ref(false);
const serviceRecords = ref([]);
const recordFilters = reactive({ date: '', staffId: '' });
async function loadServiceRecords() {
  recordsLoading.value = true;
  try { serviceRecords.value = await getServiceRecords(Object.fromEntries(Object.entries(recordFilters).filter(([, value]) => value))); }
  finally { recordsLoading.value = false; }
}
async function openServiceRecords() {
  const result = await getStaffList();
  staffList.value = Array.isArray(result) ? result : (result.staff || result.data || []);
  recordsDialog.value = true;
  await loadServiceRecords();
}
const summary = reactive({ holdingCount: 0, paidAmount: '0.00', redeemedUses: 0, remainingUses: 0 });
const planDialog = ref(false);
const editingPlan = ref(null);
const purchaseDialog = ref(false);
const planForm = reactive({ name: '', serviceId: '', totalUses: 3, price: '99.00', validDays: 90, active: true });
const purchaseForm = reactive({ memberId: '', planId: '', paidAmount: '', paymentMethod: 'DOUYIN', requestKey: '' });
const paymentOptions = [
  { value: 'WECHAT_PAY', label: '微信支付' }, { value: 'ALIPAY', label: '支付宝' },
  { value: 'DOUYIN', label: '抖音' }, { value: 'MEITUAN', label: '美团' },
  { value: 'CASH', label: '现金' }, { value: 'CARD_SWIPE', label: '银行卡' }, { value: 'OTHER', label: '其他' },
];

// P0 缺口补齐：退款/作废表单、审计记录（口径以后端 p0GapPolicies.js 为准）。
const closeoutDialog = ref(false);
const closeoutTarget = ref(null);
const closeoutForm = reactive({ action: 'REFUND', refundAmount: '', reason: '', approvedBy: '', requestKey: '' });
const auditDialog = ref(false);
const auditTarget = ref(null);
const auditMap = reactive({});
const auditLoading = reactive({});
const auditErrors = reactive({});
const auditLoader = createLazyAuditLoader(getPackageAudits, { data: auditMap, loading: auditLoading, errors: auditErrors });
const currentAudits = computed(() => (auditTarget.value ? auditMap[auditTarget.value.id] || [] : []));

const activePlans = computed(() => plans.value.filter(item => item.active));
const filteredHoldings = computed(() => {
  const key = keyword.value.trim().toLowerCase();
  if (!key) return holdings.value;
  return holdings.value.filter(item => [item.member?.name, item.member?.phone, item.planName, item.serviceNameSnapshot || item.plan?.service?.name]
    .some(value => String(value || '').toLowerCase().includes(key)));
});

const section = ref('holdings');
const showSummary = ref(false);
const tabs = computed(() => [
  { id: 'holdings', label: '已有套餐', count: holdings.value.length },
  ...(canManage.value ? [{ id: 'plans', label: '套餐模板', count: plans.value.length }] : []),
  ...(canViewRecords.value ? [{ id: 'ranking', label: '久未到店排行' }] : []),
]);
watch(tabs, items => { if (!items.some(item => item.id === section.value)) section.value = 'holdings'; });

const planKeyword = ref('');
const planFilter = ref('all');
const filteredPlans = computed(() => {
  const key = planKeyword.value.trim().toLowerCase();
  return plans.value.filter(row => (planFilter.value === 'all' || row.active === (planFilter.value === 'active'))
    && [row.name, row.service?.name].some(text => (text || '').toLowerCase().includes(key)));
});
const pageSize = 10;
const pages = reactive({ holdings: 1, plans: 1 });
const listCount = computed(() => section.value === 'plans' ? filteredPlans.value.length : filteredHoldings.value.length);
function pageRows(rows, key, filters) {
  watch(filters, () => { pages[key] = 1; });
  watch(() => rows.value.length, count => {
    pages[key] = Math.min(pages[key], Math.ceil(count / pageSize) || 1);
  });
  return computed(() => rows.value.slice((pages[key] - 1) * pageSize, pages[key] * pageSize));
}
const pageHoldings = pageRows(filteredHoldings, 'holdings', [keyword]);
const pagePlans = pageRows(filteredPlans, 'plans', [planKeyword, planFilter]);

async function loadAll() {
  loading.value = true;
  try {
    const [holdingData, planData, serviceData, memberData, summaryData] = await Promise.all([
      getPackageHoldings(), getPackagePlans(), getPackageServices(),
      getMembers({ page: 1, limit: 100 }), userStore.userRole === 'CASHIER' ? Promise.resolve({}) : getPackageSummary(),
    ]);
    holdings.value = holdingData;
    plans.value = planData;
    services.value = serviceData;
    members.value = memberData.members || memberData.data || [];
    Object.assign(summary, summaryData);
    auditLoader.reset();
    await inactivityRanking.value?.refresh();
  } finally { loading.value = false; }
}

function openPlan(row = null) {
  editingPlan.value = row ? { id: row.id, revision: row.revision } : null;
  Object.assign(planForm, row ? { name: row.name, serviceId: row.serviceId, totalUses: row.totalUses, price: String(row.price), validDays: row.validDays, active: row.active } : { name: '', serviceId: '', totalUses: 3, price: '99.00', validDays: 90, active: true });
  planDialog.value = true;
}
async function savePlan() {
  const validationError = validatePackagePlan(planForm);
  if (validationError) return ElMessage.warning(validationError);
  saving.value = true;
  try {
    const data = { name: planForm.name.trim(), serviceId: planForm.serviceId, totalUses: planForm.totalUses, price: Number(planForm.price).toFixed(2) };
    if (editingPlan.value) await updatePackagePlan(editingPlan.value.id, { ...data, active: planForm.active, expectedRevision: editingPlan.value.revision });
    else await createPackagePlan({ ...data, validDays: planForm.validDays || null });
    ElMessage.success(editingPlan.value ? '套餐模板已更新，已售次卡权益不变' : '套餐模板已创建');
    planDialog.value = false;
    await loadAll();
  } finally { saving.value = false; }
}

async function removePlan(row) {
  try {
    await ElMessageBox.confirm(`删除模板“${row.name}”？仅无已售次卡引用的模板允许删除。`, '老板确认删除', { type: 'warning' });
    await deletePackagePlan(row.id);
    ElMessage.success('套餐模板已删除');
    await loadAll();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    throw error;
  }
}

function openPurchase() {
  purchaseForm.requestKey = crypto.randomUUID();
  purchaseDialog.value = true;
}
function closePurchase() { purchaseDialog.value = false; purchaseForm.requestKey = ''; }
function applyPlanPrice(id) {
  const item = plans.value.find(plan => plan.id === id);
  if (item) purchaseForm.paidAmount = String(item.price);
}
async function savePurchase() {
  if (!purchaseForm.memberId || !purchaseForm.planId || Number(purchaseForm.paidAmount) <= 0) return ElMessage.warning('请完整填写办理信息');
  if (!purchaseForm.requestKey) purchaseForm.requestKey = crypto.randomUUID();
  saving.value = true;
  try {
    await purchasePackage({ ...purchaseForm, paidAmount: Number(purchaseForm.paidAmount).toFixed(2) });
    ElMessage.success('套餐办理成功，收款已记入套餐台账');
    closePurchase();
    await loadAll();
  } finally { saving.value = false; }
}

async function redeem(row) {
  if (redeemForm.locked && redeemTarget.value?.id !== row.id) return ElMessage.warning('请先完成上一次扣次的重试');
  if (!redeemForm.locked) {
    redeemTarget.value = row;
    Object.assign(redeemForm, { staffId: '', quantity: 1, note: '', requestKey: crypto.randomUUID(), locked: false });
  }
  const result = await getStaffList({ status: 'ACTIVE' });
  staffList.value = (Array.isArray(result) ? result : (result.staff || result.data || [])).filter(person => person.canPerformService);
  redeemDialog.value = true;
}
async function submitRedeem() {
  if (!redeemForm.staffId) return ElMessage.warning('请选择美容师');
  if (!validRedeemQuantity(redeemForm.quantity, redeemForm.locked ? undefined : redeemTarget.value?.remainingUses)) return ElMessage.warning('扣次数量必须为不超过剩余次数的正整数');
  if (busyId.value) return;
  redeemForm.locked = true;
  sessionStorage.setItem(pendingRedeemKey, JSON.stringify({ holdingId: redeemTarget.value.id, staffId: redeemForm.staffId, quantity: redeemForm.quantity, note: redeemForm.note, requestKey: redeemForm.requestKey }));
  busyId.value = redeemTarget.value.id;
  try {
    await redeemPackage(redeemTarget.value.id, { requestKey: redeemForm.requestKey, staffId: redeemForm.staffId, quantity: redeemForm.quantity, note: redeemForm.note });
    ElMessage.success(`已扣除${redeemForm.quantity}次`);
    sessionStorage.removeItem(pendingRedeemKey);
    redeemForm.locked = false;
    redeemDialog.value = false;
    await loadAll();
  } catch (error) {
    if (definitiveRedeemRejection(error)) {
      sessionStorage.removeItem(pendingRedeemKey);
      redeemForm.locked = false;
      await loadAll();
      redeemTarget.value = holdings.value.find(row => row.id === redeemTarget.value.id) || redeemTarget.value;
      redeemForm.quantity = Math.min(redeemForm.quantity, Math.max(1, redeemTarget.value.remainingUses || 0));
    }
    // API interceptor already reports failures; preserve pending state for unknown outcomes.
  } finally { busyId.value = ''; }
}

async function reverseUsage(usage) {
  let reason;
  try {
    const result = await ElMessageBox.prompt(`撤销后会恢复${usage.quantity ?? 1}次，请填写原因`, '撤销扣次', { inputPlaceholder: '例如：员工误操作', inputValidator: value => Boolean(value?.trim()) || '必须填写原因', confirmButtonText: '确认撤销', cancelButtonText: '取消' });
    reason = result.value.trim();
  } catch { return; }
  await reversePackageUsage(usage.id, { reason });
  ElMessage.success('扣次已撤销，次数已恢复');
  await loadAll();
}

async function toggleStatus(row) {
  const status = row.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
  await setPackageStatus(row.id, status);
  ElMessage.success(status === 'ACTIVE' ? '次卡已恢复' : '次卡已暂停');
  await loadAll();
}

function openCloseout(row, action) {
  closeoutTarget.value = row;
  Object.assign(closeoutForm, {
    action, refundAmount: '', reason: '', approvedBy: '', requestKey: crypto.randomUUID(),
  });
  closeoutDialog.value = true;
}

async function saveCloseout() {
  if (!closeoutTarget.value) return;
  if (!closeoutForm.reason.trim() || !closeoutForm.approvedBy.trim()) return ElMessage.warning('请填写原因和审批人');
  const amount = Number(closeoutForm.refundAmount);
  if (closeoutForm.action === 'REFUND' && (!Number.isFinite(amount) || amount <= 0)) {
    return ElMessage.warning('请填写有效的退款金额');
  }
  const payload = {
    requestKey: closeoutForm.requestKey || crypto.randomUUID(),
    reason: closeoutForm.reason.trim(),
    approvedBy: closeoutForm.approvedBy.trim(),
  };
  if (closeoutForm.action === 'REFUND') payload.refundAmount = amount.toFixed(2);
  saving.value = true;
  try {
    if (closeoutForm.action === 'REFUND') {
      await refundPackage(closeoutTarget.value.id, payload);
    } else {
      await voidPackage(closeoutTarget.value.id, payload);
    }
    ElMessage.success(closeoutForm.action === 'REFUND' ? '套餐已退款，审计已记录' : '套餐已作废，审计已记录');
    closeoutDialog.value = false;
    await loadAll();
  } finally { saving.value = false; }
}

async function loadAudit(id, force = false) {
  if (!canManage.value || !id) return;
  try { await auditLoader.load(id, { force }); }
  catch { /* The request interceptor reports the error; the ledger keeps a retry state. */ }
}
function onHoldingExpand(row, expandedRows) {
  if (expandedRows.some(item => item.id === row.id)) return loadAudit(row.id);
}
function openAudits(row) {
  auditTarget.value = row;
  auditDialog.value = true;
  return loadAudit(row.id);
}

async function removeHolding(row) {
  await ElMessageBox.confirm('仅删除已退款/作废且没有扣次引用的次卡，历史审计会保留。继续吗？', '老板确认删除');
  await deletePackageHolding(row.id);
  ElMessage.success('次卡已删除');
  await loadAll();
}

const expired = row => Boolean(row.expiresAt && new Date(row.expiresAt) <= new Date());
const isClosed = row => ['REFUNDED', 'VOID'].includes(row.status);
const canCloseout = row => !isClosed(row) && ['ACTIVE', 'PAUSED'].includes(row.status);
const canRedeem = row => row.status === 'ACTIVE' && row.planActiveSnapshot !== false && row.remainingUses > 0 && !expired(row);
const statusText = row => row.status === 'REFUNDED' ? '已退款'
  : row.status === 'VOID' ? '已作废'
    : expired(row) ? '已过期'
      : row.remainingUses <= 0 ? '已用完'
        : row.status === 'ACTIVE' ? '可使用' : '已暂停';
const statusType = row => row.status === 'REFUNDED' ? 'danger'
  : row.status === 'VOID' ? 'info'
    : canRedeem(row) ? 'success'
      : row.status === 'PAUSED' ? 'warning' : 'info';
const formatDate = (value, dateOnly = false) => new Intl.DateTimeFormat('zh-CN', dateOnly ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

onMounted(async () => {
  await loadAll();
  const raw = sessionStorage.getItem(pendingRedeemKey);
  if (!raw) return;
  try {
    const pending = JSON.parse(raw);
    redeemTarget.value = holdings.value.find(item => item.id === pending.holdingId) || { id: pending.holdingId };
    Object.assign(redeemForm, { quantity: 1 }, pending, { locked: true });
    const result = await getStaffList({ status: 'ACTIVE' });
    staffList.value = Array.isArray(result) ? result : (result.staff || result.data || []);
    redeemDialog.value = true;
    ElMessage.warning('上次扣次结果待确认，请重试查询结果');
  } catch {
    ElMessage.error('无法读取待确认的扣次，请联系管理员核对');
  }
});
</script>

<style scoped>
.package-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; container: packages / inline-size; color: var(--brand-ink); }
.page-heading, .toolbar, .list-footer, .holding-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.page-heading h2 { margin: 0; font-size: 22px; }
.package-tabs { display: flex; gap: 30px; border-bottom: 1px solid var(--brand-border); }
.package-tabs button { display: flex; align-items: center; gap: 7px; padding: 7px 1px 13px; margin-bottom: -1px; border: 0; border-bottom: 3px solid transparent; background: transparent; cursor: pointer; color: #726b60; font-size: 15px; }
.package-tabs button[aria-pressed=true] { border-color: var(--brand-emphasis); color: var(--brand-ink); font-weight: 600; }
.package-tabs small { background: #f1eee7; padding: 2px 7px; border-radius: 12px; margin: 0; font-weight: 500; }
.package-tabs button[aria-pressed=true] small { background: #eee3ca; color: #745821; }
.toolbar { margin-bottom: 16px; }
.muted, small, .list-footer { color: #746e65; margin: 0; font-size: 13px; line-height: 1.55; }
.holdings-search { max-width: 365px; min-width: 0; }
.toolbar-actions, .holding-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.toolbar-actions { margin-left: auto; justify-content: flex-end; flex-shrink: 0; }
.toolbar-actions :deep(.el-button + .el-button), .holding-actions :deep(.el-button + .el-button) { margin-left: 0; }
.list-surface, .holding-card { border: 1px solid var(--brand-border); background: var(--brand-surface); border-radius: 12px; }
.holdings-table :deep(.el-table__inner-wrapper::before) { display: none; }
.list-footer { flex-wrap: wrap; }
.plan-row { display: grid; grid-template-columns: minmax(0, 2.5fr) .75fr 1fr 1.1fr .75fr 95px; align-items: center; gap: 14px; padding: 14px 20px; overflow-wrap: anywhere; font-size: 14px; }
.plan-row + .plan-row { border-top: 1px solid var(--brand-border); }
.plan-header { background: #f7f4ee; color: #635d55; border-radius: 12px 12px 0 0; font-size: 13px; }
.plan-title small { margin: 3px 0 0; }
.plan-management > small { margin-top: 12px; }
.plan-actions, .plan-header span:last-child { text-align: right; }
.plan-price { font-variant-numeric: tabular-nums; }
.overview { margin-bottom: 16px; }
.summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr)); gap: 10px; margin-bottom: 10px; }
.summary-grid :deep(.el-card__body) { display: grid; gap: 6px; padding: 14px; font-size: 13px; overflow-wrap: anywhere; }
.summary-grid strong { font-size: 18px; color: var(--brand-emphasis); }
.usage-panel { padding: 12px 36px; max-width: 900px; }
.usage-title { font-weight: 600; margin-bottom: 12px; }
.audit-panel { margin-top: 22px; border-top: 1px dashed #e4e7ed; padding-top: 18px; }
.records-cards { display: none; }
.holdings-cards { display: none; }
.holding-card { display: grid; grid-template-columns: minmax(0,1fr); gap: 8px; padding: 14px; font-size: 14px; overflow-wrap: anywhere; }
.holding-head { font-size: 16px; }
.holding-actions { padding-top: 2px; }
.usage-mobile summary { cursor: pointer; color: var(--brand-emphasis); }
.record-card { display: grid; gap: 6px; padding: 12px 0; border-bottom: 1px solid #e4e7ed; }
.record-card > div:first-child { display: flex; justify-content: space-between; }
small { display: block; margin: 4px 0; }
@container packages (max-width: 984px) {
  .holdings-table { display: none; }
  .holdings-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(360px, 100%), 1fr)); gap: 12px; align-items: start; }
}
@container packages (max-width: 710px) {
  .toolbar { flex-direction: column; align-items: stretch; gap: 10px; }
  .holdings-search { max-width: none; width: 100%; }
  .toolbar-actions { margin-left: 0; justify-content: space-between; gap: 6px; }
  .toolbar-actions :deep(.el-button), .holding-actions :deep(.el-button) { padding-inline: 10px; min-height: 38px; }
  .plan-row { grid-template-columns: auto 1fr auto; gap: 9px; padding: 14px; font-size: 13px; }
  .plan-header { display: none; }
  .plan-header + .plan-row { border-top: none; }
  .plan-title { grid-column: 1 / 3; font-size: 15px; }
  .plan-state { grid-area: 1 / 3; justify-self: end; }
  .plan-time::before { content: "· "; }
  .plan-uses, .plan-time { color: #6f685f; }
  .plan-price { justify-self: end; font-size: 15px; }
  .plan-actions { grid-column: 1 / -1; }
  .plan-actions :deep(.el-button) { min-height: 32px; padding-inline: 5px; }
}
@container packages (max-width: 470px) {
  .package-tabs { gap: 0; justify-content: space-between; }
  .package-tabs button { font-size: 14px; gap: 0; }
  .package-tabs small { display: none; }
  .list-footer { justify-content: center; }
  .toolbar-actions :deep(.el-button), .holding-actions :deep(.el-button) { flex: 1; padding-inline: 6px; font-size: 13px; }
}
@media (max-width: 767px) {
  .records-table { display: none; }
  .records-cards { display: block; max-height: 50vh; overflow-y: auto; }
}
</style>
